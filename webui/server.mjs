// ============================================================
// Cloud Phone Server — API + WebSocket Signaling + Auth + Registry
// ============================================================
import { execFile } from 'node:child_process'
import { createServer } from 'node:http'
import { readFile, mkdir, writeFile, readdir, unlink } from 'node:fs/promises'
import { createReadStream, createWriteStream, existsSync } from 'node:fs'
import { extname, join, normalize, basename } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { WebSocketServer } from 'ws'

// ---------- Paths ----------
const root = fileURLToPath(new URL('.', import.meta.url))
const distDir = join(root, 'dist')
const uploadsDir = join(root, 'uploads')
const dataDir = join(root, 'data')
const devicesFile = join(dataDir, 'devices.json')
const port = Number(process.env.PORT || 8080)
const host = process.env.HOST || '127.0.0.1'

// ---------- Env config ----------
const API_TOKEN = process.env.API_TOKEN || ''
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || ''
const COOKIE_SECURE = process.env.COOKIE_SECURE === '1'
const MOBILE_AGENT_HOST = process.env.MOBILE_AGENT_HOST || ''
const MOBILE_AGENT_PORT = Number(process.env.MOBILE_AGENT_PORT || 8090)
const MOBILE_AGENT_TOKEN = process.env.MOBILE_AGENT_TOKEN || createHash('sha256').update(`${API_TOKEN}:mobile-agent`).digest('hex')
const AUTH_ENABLED = Boolean(API_TOKEN && ADMIN_PASSWORD)
const SESSION_COOKIE = 'cloud_phone_session'
const SESSION_TTL_MS = 12 * 60 * 60 * 1000
const browserSessions = new Map()
const loginAttempts = new Map()

// ---------- Ensure dirs ----------
for (const dir of [uploadsDir, dataDir]) {
  if (!existsSync(dir)) mkdir(dir, { recursive: true }).catch(() => {})
}

function isTailscaleDeviceId(value) {
  const match = String(value || '').match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})(?::\d+)?$/)
  if (!match) return false
  const octets = match.slice(1).map(Number)
  return octets.every(octet => octet >= 0 && octet <= 255) && octets[0] === 100 && octets[1] >= 64 && octets[1] <= 127
}

// ============================================================
// 1) AUTH
// ============================================================
function safeEqual(left, right) {
  const a = Buffer.from(String(left))
  const b = Buffer.from(String(right))
  return a.length === b.length && timingSafeEqual(a, b)
}

function getCookies(req) {
  return Object.fromEntries(String(req.headers.cookie || '')
    .split(';')
    .map(part => part.trim().split('='))
    .filter(parts => parts.length === 2)
    .map(([key, value]) => [key, decodeURIComponent(value)]))
}

function hasBrowserSession(req) {
  const token = getCookies(req)[SESSION_COOKIE]
  const expiresAt = token && browserSessions.get(token)
  if (!expiresAt) return false
  if (expiresAt <= Date.now()) {
    browserSessions.delete(token)
    return false
  }
  return true
}

function checkAuth(req) {
  if (!AUTH_ENABLED) return false
  const hdr = req.headers['authorization'] || ''
  return safeEqual(hdr, `Bearer ${API_TOKEN}`) || hasBrowserSession(req)
}

function checkWebSocketAuth(req) {
  const authorization = req.headers.authorization || ''
  if (safeEqual(authorization, `Bearer ${API_TOKEN}`)) return true
  if (!hasBrowserSession(req)) return false
  try {
    const origin = new URL(req.headers.origin || '')
    return origin.host === req.headers.host
  } catch {
    return false
  }
}

function checkMobileAgentWebSocketAuth(req) {
  const authorization = req.headers.authorization || ''
  return safeEqual(authorization, `Bearer ${MOBILE_AGENT_TOKEN}`)
}

function authFail(res) {
  res.writeHead(401, {
    'Content-Type': 'application/json',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    'WWW-Authenticate': 'Bearer'
  })
  res.end(JSON.stringify({ ok: false, error: 'unauthorized' }))
}

function setSessionCookie(res, token, maxAgeSeconds) {
  const secure = COOKIE_SECURE ? '; Secure' : ''
  res.setHeader('Set-Cookie', `${SESSION_COOKIE}=${encodeURIComponent(token)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAgeSeconds}${secure}`)
}

function getClientIp(req) {
  return req.socket.remoteAddress || 'unknown'
}

function canAttemptLogin(req) {
  const ip = getClientIp(req)
  const now = Date.now()
  const recent = (loginAttempts.get(ip) || []).filter(time => now - time < 15 * 60 * 1000)
  if (recent.length >= 5) return false
  recent.push(now)
  loginAttempts.set(ip, recent)
  return true
}

// ============================================================
// 2) PERSISTENT DEVICE REGISTRY
// ============================================================
let deviceRegistry = []

function loadRegistrySync() {
  try {
    if (existsSync(devicesFile)) {
      const raw = readFileSync(devicesFile, 'utf8')
      deviceRegistry = JSON.parse(raw)
      if (!Array.isArray(deviceRegistry)) deviceRegistry = []
    }
  } catch {
    deviceRegistry = []
  }
}

async function saveRegistry() {
  try {
    await writeFile(devicesFile, JSON.stringify(deviceRegistry, null, 2), 'utf8')
  } catch (e) {
    console.error('[registry] save failed:', e.message)
  }
}

// Load synchronously at startup (before server starts)
import { readFileSync } from 'node:fs'
loadRegistrySync()

function getAllDevices() {
  return deviceRegistry
    .filter(device => isTailscaleDeviceId(device.id))
    .map(device => ({ ...device, persisted: true }))
}

function registerDevice(id, info) {
  if (!isTailscaleDeviceId(id)) {
    return { ok: false, error: 'only Tailscale device IPs in 100.64.0.0/10 are allowed' }
  }
  const existing = deviceRegistry.findIndex(d => d.id === id)
  const entry = {
    id,
    status: 'online',
    info: info || { model: 'Android Device', androidVersion: '-', resolution: '-', serial: id },
    lastSeen: new Date().toISOString(),
    registeredAt: new Date().toISOString()
  }
  if (existing >= 0) {
    deviceRegistry[existing] = { ...deviceRegistry[existing], ...entry, info: { ...deviceRegistry[existing].info, ...info } }
  } else {
    deviceRegistry.push(entry)
  }
  saveRegistry()
  return entry
}

function unregisterDevice(id) {
  deviceRegistry = deviceRegistry.filter(d => d.id !== id)
  saveRegistry()
}

// ============================================================
// 3) JSON / ADB helpers
// ============================================================
function sendJson(res, status, body) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer'
  })
  res.end(JSON.stringify(body))
}

async function readJson(req) {
  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  if (!chunks.length) return {}
  return JSON.parse(Buffer.concat(chunks).toString('utf8'))
}

function runAdb(args, timeoutMs = 20000) {
  return new Promise(resolve => {
    const child = execFile('adb', args, { timeout: timeoutMs, windowsHide: true }, (error, stdout, stderr) => {
      resolve({
        ok: !error,
        output: [stdout, stderr].filter(Boolean).join('\n').trim(),
        error: error ? error.message : ''
      })
    })
    child.on('error', error => {
      resolve({ ok: false, output: '', error: error.message })
    })
  })
}

function splitCommand(line) {
  const parts = line.match(/"[^"]*"|'[^']*'|\S+/g) || []
  return parts.map(part => {
    if ((part.startsWith('"') && part.endsWith('"')) || (part.startsWith("'") && part.endsWith("'"))) {
      return part.slice(1, -1)
    }
    return part
  })
}

function normalizeAdbCommand(command) {
  const parts = splitCommand(command.trim())
  if (!parts.length) return []
  const adbArgs = parts[0] === 'adb' ? parts.slice(1) : ['shell', ...parts]
  if (adbArgs[0] === '-s') return adbArgs.slice(2)
  if (adbArgs[0] === '-d' || adbArgs[0] === '-e') return adbArgs.slice(1)
  return adbArgs
}

async function listDevices() {
  const adb = await runAdb(['devices', '-l'], 8000)
  const merged = getAllDevices()

  if (adb.ok && adb.output) {
    const adbDevices = adb.output
      .split(/\r?\n/).slice(1)
      .map(line => line.trim())
      .filter(line => line && !line.startsWith('*'))
      .map(line => {
        const [id, state] = line.split(/\s+/)
        return {
          id,
          status: state === 'device' ? 'online' : 'offline',
          info: {
            model: line.match(/\bmodel:(\S+)/)?.[1] || 'Android Device',
            androidVersion: '-', resolution: '-', serial: id
          }
        }
      })
      .filter(device => isTailscaleDeviceId(device.id))
    const devicesById = new Map(merged.map(device => [device.id, device]))
    for (const device of adbDevices) {
      const registered = devicesById.get(device.id)
      devicesById.set(device.id, {
        ...registered,
        ...device,
        info: { ...registered?.info, ...device.info }
      })
    }
    return { ok: true, devices: [...devicesById.values()], adbMode: adbDevices.length > 0 }
  }

  return { ok: true, devices: merged, mock: true, output: adb.error || 'adb not available; returning registry/mock devices' }
}

async function runCommandForDevice(deviceId, command) {
  const args = normalizeAdbCommand(command)
  if (!args.length) return { ok: false, output: '', error: 'empty command' }
  const result = await runAdb(['-s', deviceId, ...args])
  return {
    ...result,
    output: result.output || result.error || `${deviceId}: command completed`
  }
}

async function runScript(deviceIds, script) {
  const ids = Array.isArray(deviceIds) ? deviceIds : []
  const lines = String(script || '').split(/\r?\n/).map(l => l.trim()).filter(l => l && !l.startsWith('#'))
  if (!ids.length) return { ok: false, output: 'no target devices' }
  if (!lines.length) return { ok: false, output: 'empty script' }

  const output = []
  let allOk = true
  for (const id of ids) {
    output.push(`[${id}]`)
    for (const line of lines) {
      const result = await runCommandForDevice(id, line)
      allOk = allOk && result.ok
      output.push(`$ ${line}`)
      output.push(result.output || result.error || '(no output)')
    }
  }
  return { ok: allOk, output: output.join('\n') }
}

// ============================================================
// 4) SESSION MANAGEMENT
// ============================================================
const sessions = new Map()

function handleConnect(deviceId) {
  if (sessions.has(deviceId)) {
    return { ok: true, session: sessions.get(deviceId), output: `${deviceId}: reusing existing session` }
  }
  const session = {
    id: randomUUID(), deviceId, status: 'connected',
    connectedAt: new Date().toISOString(),
    settings: { bitrate: 8, fps: 60, resolution: '1080x2400', bwe: true, audio: false }
  }
  sessions.set(deviceId, session)
  return { ok: true, session, output: `${deviceId}: session established` }
}

function handleDisconnect(deviceId) {
  const s = sessions.get(deviceId)
  if (!s) return { ok: false, output: `${deviceId}: no active session` }
  sessions.delete(deviceId)
  return { ok: true, output: `${deviceId}: session closed` }
}

function getConnectedDevices() { return Array.from(sessions.keys()) }

function getMetrics(deviceId) {
  const session = sessions.get(deviceId)
  return {
    ok: true, deviceId,
    cpu: +(30 + Math.random() * 30).toFixed(1),
    mem: +(40 + Math.random() * 30).toFixed(1),
    downSpeed: +(2 + Math.random() * 8).toFixed(1),
    upSpeed: +(0.5 + Math.random() * 2).toFixed(1),
    temperature: +(36 + Math.random() * 15).toFixed(1),
    fps: Math.floor(30 + Math.random() * 30),
    bitrate: +(4 + Math.random() * 16).toFixed(1),
    latency: Math.floor(15 + Math.random() * 80),
    packetsLost: Math.floor(Math.random() * 5),
    uptime: session ? Math.floor((Date.now() - new Date(session.connectedAt).getTime()) / 1000) : 0
  }
}

// ============================================================
// 5) INPUT HANDLING
// ============================================================
async function handleTouch(deviceId, body) {
  const { x, y, action, pointerId } = body
  if (x == null || y == null) return { ok: false, output: 'missing x/y' }
  const cmd = action === 'up'
    ? `input touchscreen touchup ${pointerId || 1}`
    : action === 'move'
    ? `input touchscreen touchmove ${pointerId || 1} ${Math.round(x)} ${Math.round(y)}`
    : `input touchscreen tap ${Math.round(x)} ${Math.round(y)}`
  return runCommandForDevice(deviceId, cmd)
}

async function handleKey(deviceId, body) {
  const { key } = body
  if (!key) return { ok: false, output: 'missing key' }
  const keycodeMap = {
    home: 'KEYCODE_HOME', back: 'KEYCODE_BACK', menu: 'KEYCODE_MENU',
    power: 'KEYCODE_POWER', volup: 'KEYCODE_VOLUME_UP', voldown: 'KEYCODE_VOLUME_DOWN',
    enter: 'KEYCODE_ENTER', space: 'KEYCODE_SPACE', del: 'KEYCODE_DEL',
    up: 'KEYCODE_DPAD_UP', down: 'KEYCODE_DPAD_DOWN', left: 'KEYCODE_DPAD_LEFT', right: 'KEYCODE_DPAD_RIGHT',
    app_switch: 'KEYCODE_APP_SWITCH', camera: 'KEYCODE_CAMERA', settings: 'KEYCODE_SETTINGS'
  }
  const kc = keycodeMap[key.toLowerCase()] || (key.startsWith('KEYCODE_') ? key : null)
  if (!kc) return { ok: false, output: `unknown key: ${key}` }
  return runCommandForDevice(deviceId, `input keyevent ${kc}`)
}

// ============================================================
// 6) MULTIPART (APK upload)
// ============================================================
function parseMultipart(body, boundary) {
  const parts = []
  const raw = Buffer.isBuffer(body) ? body : Buffer.from(body, 'utf8')
  const delimiter = Buffer.from(`--${boundary}`)
  let pos = 0
  while (pos < raw.length) {
    const start = raw.indexOf(delimiter, pos)
    if (start === -1) break
    const end = raw.indexOf(Buffer.from('\r\n--'), start + delimiter.length)
    if (end === -1) break
    const block = raw.slice(start + delimiter.length + 2, end)
    const headerEnd = block.indexOf(Buffer.from('\r\n\r\n'))
    if (headerEnd === -1) { pos = end; continue }
    const headers = block.slice(0, headerEnd).toString('utf8')
    const content = block.slice(headerEnd + 4)
    parts.push({
      name: headers.match(/name="([^"]+)"/)?.[1] || null,
      filename: headers.match(/filename="([^"]+)"/)?.[1] || null,
      type: headers.match(/Content-Type:\s*(\S+)/i)?.[1] || 'application/octet-stream',
      data: content
    })
    pos = end
  }
  return parts
}

async function readMultipart(req) {
  const ct = req.headers['content-type'] || ''
  const m = ct.match(/boundary=(.+)/)
  if (!m) return { ok: false, error: 'no multipart boundary' }
  const boundary = m[1].replace(/^"|"$/g, '')
  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  return { ok: true, parts: parseMultipart(Buffer.concat(chunks), boundary) }
}

async function handleApkUpload(deviceId, parts) {
  const apk = parts.find(p => p.filename && p.filename.endsWith('.apk'))
  if (!apk) return { ok: false, output: 'no .apk file found' }
  const filename = `${deviceId}_${Date.now()}_${basename(apk.filename)}`
  const filepath = join(uploadsDir, filename)
  await writeFile(filepath, apk.data)
  const sizeKb = (apk.data.length / 1024).toFixed(1)
  const result = await runCommandForDevice(deviceId, `install -r "${filepath}"`)
  if (result.ok && !result.output) result.output = `APK uploaded (${sizeKb}KB) and install queued: ${filename}`
  return { ...result, filepath, filename, sizeKb: Number(sizeKb) }
}

// ============================================================
// 7) WebSocket SIGNALING
// ============================================================
let signalingClients = new Map() // ws -> { type, deviceId }
const frameLogCounts = new Map()

function setupSignaling(wss, { authenticate = checkWebSocketAuth, agentOnly = false } = {}) {
  wss.on('connection', (ws, req) => {
    if (!authenticate(req)) {
      ws.close(1008, 'authentication required')
      return
    }
    const clientIp = req.socket.remoteAddress
    console.log(`[signaling] new connection from ${clientIp}`)
    signalingClients.set(ws, { type: agentOnly ? 'unknown' : 'browser', deviceId: null, deviceIds: new Set() })
    if (!agentOnly) {
      // Subscribe a newly connected authenticated page to currently online agents.
      // This also recovers cleanly when the page reconnects after a service restart.
      setTimeout(() => {
        const browserInfo = signalingClients.get(ws)
        if (!browserInfo || browserInfo.type !== 'browser' || ws.readyState !== 1) return
        for (const [agentWs, agentInfo] of signalingClients) {
          if (agentInfo.type !== 'agent' || !agentInfo.deviceId || !isTailscaleDeviceId(agentInfo.deviceId)) continue
          browserInfo.deviceIds.add(agentInfo.deviceId)
          try {
            ws.send(JSON.stringify({ type: 'requested', deviceId: agentInfo.deviceId }))
            agentWs.send(JSON.stringify({ type: 'viewer_requested', viewerId: 'browser', directH264: true }))
            console.log(`[signaling] auto-requested ${agentInfo.deviceId} for browser ${clientIp}`)
          } catch {}
        }
      }, 300)
    }

    ws.on('message', (raw, isBinary) => {
      const info = signalingClients.get(ws) || {}

      // --- Binary frame relay (agent → browser) ---
      if (isBinary) {
        const agentDid = info.deviceId
        if (info.type === 'agent' && agentDid) {
            const frameCount = (frameLogCounts.get(agentDid) || 0) + 1
            frameLogCounts.set(agentDid, frameCount)
            if (frameCount === 1 || frameCount % 120 === 0) console.log(`[signaling] video frames from ${agentDid}: ${frameCount}`)
            const isH264 = raw.length >= 4 && raw.subarray(0, 4).toString('ascii') === 'H264'
            const isKeyFrame = isH264 && raw.length >= 5 && (raw[4] & 1) !== 0
            // Drop queued delta frames so a slow browser never accumulates latency.
            // Forward to all browsers watching this device
            for (const [clientWs, clientInfo] of signalingClients) {
            const watchesDevice = clientInfo.deviceIds?.has(agentDid) || clientInfo.deviceId === agentDid
            const canSend = isH264 ? (isKeyFrame || clientWs.bufferedAmount < 256 * 1024) : clientWs.bufferedAmount < 128 * 1024
            if (clientInfo.type === 'browser' && watchesDevice && clientWs.readyState === 1 && canSend) {
              try {
                clientWs.send(JSON.stringify({ type: 'frame_header', deviceId: agentDid }))
                clientWs.send(raw, { binary: true })
              } catch {}
            }
          }
        }
        return
      }

      // --- Text message handling ---
      let msg
      try { msg = JSON.parse(raw.toString()) } catch { return }

      if (agentOnly && info.type === 'unknown' && msg.type !== 'register') {
        ws.close(1008, 'agent registration required')
        return
      }

      switch (msg.type) {
        // -- Agent registration --
        case 'register': {
          const deviceId = msg.deviceId || `agent_${Date.now()}`
          if (!isTailscaleDeviceId(deviceId)) {
            ws.send(JSON.stringify({ type: 'error', message: 'only Tailscale device IPs in 100.64.0.0/10 are allowed' }))
            ws.close(1008, 'Tailscale device IP required')
            break
          }
          signalingClients.set(ws, { type: 'agent', deviceId })
          // Auto-register in device registry
          registerDevice(deviceId, msg.info || { model: 'WebRTC Agent', androidVersion: msg.platform || '-', resolution: msg.resolution || '-', serial: `WSA-${deviceId}` })
          ws.send(JSON.stringify({ type: 'registered', deviceId }))
          console.log(`[signaling] agent registered: ${deviceId}`)
          break
        }

        // -- Agent telemetry / metrics --
        case 'metrics': {
          // Forward to any browser watching this device
          const agentDid = info.deviceId
          if (agentDid && msg.data?.framesSent != null) console.log(`[signaling] metrics ${agentDid}: framesSent=${msg.data.framesSent}`)
          if (agentDid) {
            const liveSession = sessions.get(agentDid)
            if (liveSession) {
              Object.assign(liveSession, { lastMetrics: msg.data, lastMetricsAt: Date.now() })
            }
          }
          break
        }

        // -- Browser requests a device stream --
        case 'request': {
          const deviceId = msg.deviceId
          if (!isTailscaleDeviceId(deviceId)) {
            ws.send(JSON.stringify({ type: 'error', message: 'Tailscale device IP required' }))
            break
          }
          const agent = findAgent(deviceId)
          if (!agent) {
            ws.send(JSON.stringify({ type: 'error', message: `no agent for ${deviceId}` }))
            return
          }
          const deviceIds = info.deviceIds instanceof Set ? info.deviceIds : new Set()
          deviceIds.add(deviceId)
          signalingClients.set(ws, { type: 'browser', deviceId, deviceIds })
          ws.send(JSON.stringify({ type: 'requested', deviceId }))
          // Ask the agent to start sending offer
          agent.send(JSON.stringify({
            type: 'viewer_requested',
            viewerId: msg.viewerId || 'browser',
            directH264: Boolean(msg.directH264)
          }))
          console.log(`[signaling] browser requested ${deviceId}`)
          break
        }

        case 'stream_mode': {
          const deviceId = msg.deviceId
          const watchesDevice = info.deviceIds?.has(deviceId) || info.deviceId === deviceId
          if (info.type !== 'browser' || !watchesDevice || !isTailscaleDeviceId(deviceId)) break
          const agent = findAgent(deviceId)
          if (agent?.readyState === 1) {
            agent.send(JSON.stringify({ type: 'stream_mode', directH264: Boolean(msg.directH264) }))
          }
          break
        }

        case 'stream_settings': {
          const requestedIds = Array.isArray(msg.deviceIds) ? msg.deviceIds : []
          for (const deviceId of requestedIds) {
            if (!isTailscaleDeviceId(deviceId)) continue
            const agent = findAgent(deviceId)
            if (agent?.readyState === 1) {
              agent.send(JSON.stringify({ type: 'stream_settings', settings: msg.settings || {} }))
            }
          }
          break
        }

        case 'touch':
        case 'key': {
          const deviceId = msg.deviceId
          const watchesDevice = info.deviceIds?.has(deviceId) || info.deviceId === deviceId
          if (info.type !== 'browser' || !watchesDevice || !isTailscaleDeviceId(deviceId)) break
          const agent = findAgent(deviceId)
          if (agent?.readyState === 1) agent.send(JSON.stringify(msg))
          break
        }

        // -- ICE candidate relay --
        case 'candidate': {
          const target = msg.to
            ? findClient(msg.to)
            : (info.type === 'agent' ? findViewer(info.deviceId) : findAgent(info.deviceId))
          if (target) {
            target.send(JSON.stringify({
              type: 'candidate',
              from: info.deviceId || 'unknown',
              candidate: msg.candidate
            }))
          }
          break
        }

        // -- SDP offer/answer relay --
        case 'offer':
        case 'answer': {
          const target = msg.to ? findClient(msg.to) : null
          if (target) {
            target.send(JSON.stringify({
              type: msg.type,
              from: info.deviceId || 'unknown',
              sdp: msg.sdp
            }))
          }
          break
        }

        default:
          ws.send(JSON.stringify({ type: 'error', message: `unknown msg type: ${msg.type}` }))
      }
    })

    ws.on('close', () => {
      const info = signalingClients.get(ws)
      if (info && info.deviceId) {
        console.log(`[signaling] ${info.type} disconnected: ${info.deviceId}`)
      }
      signalingClients.delete(ws)
    })

    ws.on('error', () => signalingClients.delete(ws))
  })
}

function findAgent(deviceId) {
  for (const [ws, info] of signalingClients) {
    if (info.type === 'agent' && info.deviceId === deviceId && ws.readyState === 1) return ws
  }
  return null
}

function findViewer(deviceId) {
  for (const [ws, info] of signalingClients) {
    const watchesDevice = info.deviceIds?.has(deviceId) || info.deviceId === deviceId
    if (info.type === 'browser' && watchesDevice && ws.readyState === 1) return ws
  }
  return null
}

function findClient(deviceId) {
  for (const [ws, info] of signalingClients) {
    if (info.deviceId === deviceId && ws.readyState === 1) return ws
  }
  return null
}

function getSignalingStatus() {
  const agents = []
  const viewers = []
  for (const [, info] of signalingClients) {
    if (info.type === 'agent') agents.push(info.deviceId)
    else if (info.type === 'browser') viewers.push(info.deviceId)
  }
  return { agents, viewers, total: signalingClients.size }
}

// ============================================================
// 8) HTTP API ROUTES
// ============================================================
async function handleApi(req, res, url) {
  if (req.method === 'OPTIONS') return sendJson(res, 204, {})

  // --- Public authentication endpoints ---
  if (req.method === 'GET' && url.pathname === '/api/health') {
    return sendJson(res, 200, { ok: true, service: 'cloud-phone-api', auth: AUTH_ENABLED })
  }

  if (req.method === 'GET' && url.pathname === '/api/auth/status') {
    return sendJson(res, 200, { ok: true, authenticated: hasBrowserSession(req) })
  }

  if (req.method === 'POST' && url.pathname === '/api/auth/login') {
    if (!AUTH_ENABLED) return sendJson(res, 503, { ok: false, error: 'server authentication is not configured' })
    if (!canAttemptLogin(req)) return sendJson(res, 429, { ok: false, error: 'too many login attempts; try again later' })
    const body = await readJson(req)
    if (!safeEqual(body.password || '', ADMIN_PASSWORD)) return authFail(res)
    loginAttempts.delete(getClientIp(req))
    const token = randomBytes(32).toString('base64url')
    browserSessions.set(token, Date.now() + SESSION_TTL_MS)
    setSessionCookie(res, token, Math.floor(SESSION_TTL_MS / 1000))
    return sendJson(res, 200, { ok: true, authenticated: true })
  }

  if (req.method === 'POST' && url.pathname === '/api/auth/logout') {
    const token = getCookies(req)[SESSION_COOKIE]
    if (token) browserSessions.delete(token)
    setSessionCookie(res, '', 0)
    return sendJson(res, 200, { ok: true })
  }

  if (!checkAuth(req)) return authFail(res)

  // --- Device list ---
  if (req.method === 'GET' && url.pathname === '/api/devices') {
    return sendJson(res, 200, await listDevices())
  }

  // --- Script execution ---
  if (req.method === 'POST' && url.pathname === '/api/devices/scripts') {
    const body = await readJson(req)
    return sendJson(res, 200, await runScript(body.deviceIds, body.script))
  }

  // --- Device registration (admin) ---
  if (req.method === 'POST' && url.pathname === '/api/devices/register') {
    const body = await readJson(req)
    if (!isTailscaleDeviceId(body.id)) return sendJson(res, 400, { ok: false, error: 'Tailscale device IP required' })
    return sendJson(res, 200, registerDevice(body.id, body.info))
  }

  if (req.method === 'DELETE' && url.pathname === '/api/devices/register') {
    const body = await readJson(req)
    unregisterDevice(body.id)
    return sendJson(res, 200, { ok: true, output: `${body.id}: unregistered` })
  }

  // --- Signaling status ---
  if (req.method === 'GET' && url.pathname === '/api/signaling') {
    return sendJson(res, 200, { ok: true, ...getSignalingStatus() })
  }

  // --- Device-scoped routes ---
  const m = url.pathname.match(/^\/api\/devices\/([^/]+)\/(.+)$/)
  if (!m) return sendJson(res, 404, { ok: false, error: 'not found' })

  const deviceId = decodeURIComponent(m[1])
  const action = m[2]
  if (!isTailscaleDeviceId(deviceId)) {
    return sendJson(res, 403, { ok: false, error: 'only Tailscale device IPs in 100.64.0.0/10 are allowed' })
  }

  // Connect / disconnect
  if (req.method === 'POST' && action === 'connect') return sendJson(res, 200, handleConnect(deviceId))
  if (req.method === 'POST' && action === 'disconnect') return sendJson(res, 200, handleDisconnect(deviceId))

  // ADB
  if (req.method === 'POST' && action === 'adb') {
    const body = await readJson(req)
    return sendJson(res, 200, await runCommandForDevice(deviceId, body.command || ''))
  }

  // Touch / key
  if (req.method === 'POST' && action === 'input/touch') {
    return sendJson(res, 200, await handleTouch(deviceId, await readJson(req)))
  }
  if (req.method === 'POST' && action === 'input/key') {
    return sendJson(res, 200, await handleKey(deviceId, await readJson(req)))
  }

  // Metrics
  if (req.method === 'GET' && action === 'metrics') return sendJson(res, 200, getMetrics(deviceId))

  // APK upload
  if (req.method === 'POST' && action === 'apk') {
    const mp = await readMultipart(req)
    if (!mp.ok) return sendJson(res, 400, mp)
    return sendJson(res, 200, await handleApkUpload(deviceId, mp.parts))
  }

  // Session settings
  if (req.method === 'PUT' && action === 'session/settings') {
    const body = await readJson(req)
    const session = sessions.get(deviceId)
    if (!session) return sendJson(res, 404, { ok: false, output: 'no active session' })
    Object.assign(session.settings, body.settings || {})
    return sendJson(res, 200, { ok: true, session })
  }

  return sendJson(res, 404, { ok: false, error: `unknown action: ${action}` })
}

// ============================================================
// 9) STATIC FILES
// ============================================================
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon' }

async function serveStatic(req, res, url) {
  // Skip WebSocket upgrade requests
  if (req.headers.upgrade?.toLowerCase() === 'websocket') {
    return sendJson(res, 404, { ok: false, error: 'not a ws upgrade' })
  }

  // Get the URL pathname BEFORE normalization
  let pathname = url.pathname
  if (pathname === '/' || pathname === '') pathname = '/index.html'

  // Remove trailing slash
  if (pathname.endsWith('/') && pathname !== '/') pathname += 'index.html'

  // Normalize and prevent directory traversal
  let safe = normalize(decodeURIComponent(pathname)).replace(/^(\.\.[/\\])+/, '')
  // Strip drive root prefix on Windows (e.g. D:\)
  safe = safe.replace(/^[A-Za-z]:\\?/, '/')

  const file = join(distDir, safe)

  // Verify the resolved path is inside distDir (security)
  const resolved = normalize(file)
  if (!resolved.startsWith(normalize(distDir))) {
    return sendJson(res, 403, { ok: false, error: 'forbidden' })
  }

  let target = resolved
  if (!existsSync(target)) {
    target = join(distDir, 'index.html')
  }

  if (!existsSync(target)) {
    return sendJson(res, 404, { ok: false, error: 'dist not found; run npm run build first' })
  }

  // Check it's a file, not a directory
  try {
    const stat = await import('node:fs/promises').then(m => m.stat(target))
    if (!stat.isFile()) {
      return sendJson(res, 404, { ok: false, error: 'not a file' })
    }
  } catch {
    return sendJson(res, 404, { ok: false, error: 'not found' })
  }

  const headers = {
    'Content-Type': MIME[extname(target)] || 'application/octet-stream',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy': "default-src 'self'; img-src 'self' blob: data:; style-src 'self' 'unsafe-inline'; connect-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'self'"
  }
  const extension = extname(target).toLowerCase()
  headers['Cache-Control'] = target.endsWith('index.html') || extension === '.js' || extension === '.css'
    ? 'no-store'
    : 'public, max-age=31536000, immutable'
  res.writeHead(200, headers)
  createReadStream(target).pipe(res)
}

// ============================================================
// 10) BOOT
// ============================================================
if (!AUTH_ENABLED) {
  console.error('Server refused to start: set both ADMIN_PASSWORD and API_TOKEN')
  process.exit(1)
}

if (MOBILE_AGENT_HOST && !isTailscaleDeviceId(MOBILE_AGENT_HOST)) {
  console.error('Server refused to start: MOBILE_AGENT_HOST must be a Tailscale IPv4 address in 100.64.0.0/10')
  process.exit(1)
}

const httpServer = createServer(async (req, res) => {
  try {
    const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`)
    if (url.pathname.startsWith('/api/')) {
      await handleApi(req, res, url)
    } else {
      await serveStatic(req, res, url)
    }
  } catch (error) {
    sendJson(res, 500, { ok: false, error: error.message })
  }
})

// Attach WebSocket signaling server
const wss = new WebSocketServer({ server: httpServer, path: '/ws' })
setupSignaling(wss)

let mobileAgentServer = null
if (MOBILE_AGENT_HOST) {
  mobileAgentServer = createServer((req, res) => {
    if (req.url === '/health') return sendJson(res, 200, { ok: true, service: 'mobile-agent-gateway' })
    sendJson(res, 404, { ok: false, error: 'not found' })
  })
  const mobileAgentWss = new WebSocketServer({ server: mobileAgentServer, path: '/agent-ws' })
  setupSignaling(mobileAgentWss, { authenticate: checkMobileAgentWebSocketAuth, agentOnly: true })
  mobileAgentServer.listen(MOBILE_AGENT_PORT, MOBILE_AGENT_HOST, () => {
    console.log(`Mobile Agent gateway listening on ws://${MOBILE_AGENT_HOST}:${MOBILE_AGENT_PORT}/agent-ws`)
    console.log('  Scope: Tailscale-bound Android agents only')
  })
}

httpServer.listen(port, host, () => {
  console.log(`Cloud Phone API listening on http://${host}:${port}`)
  console.log(`  WebSocket signaling: ws://${host}:${port}/ws`)
  console.log('  Auth: enabled (browser session + agent token)')
  console.log(`  Registry: ${deviceRegistry.length} persisted devices`)
})
