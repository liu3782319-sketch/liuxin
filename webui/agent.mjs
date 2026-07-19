#!/usr/bin/env node
// ============================================================
// Cloud Phone Agent — runs on the host machine, controls a phone
// via ADB, streams screen to browser via signaling server.
// ============================================================
import { execFile, execFileSync, spawn } from 'node:child_process'
import { writeFileSync, existsSync, mkdirSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { WebSocket } from 'ws'
import { createInterface } from 'node:readline'
import net from 'node:net'

// --- Config ---
const __dirname = dirname(fileURLToPath(import.meta.url))
const LOG_DIR = join(__dirname, 'agent-logs')
if (!existsSync(LOG_DIR)) mkdirSync(LOG_DIR, { recursive: true })

// Parse CLI args
const args = process.argv.slice(2)
const DEVICE_ID = parseArg('--device', args) || 'phone_03'
const SIGNALING_URL = parseArg('--signaling', args) || 'ws://127.0.0.1:8080/ws'
const API_TOKEN = parseArg('--token', args) || process.env.API_TOKEN || ''
const ADB_PATH = parseArg('--adb', args) || 'adb'
let captureFps = parseInt(parseArg('--fps', args) || '30', 10) // target fps
let jpegQuality = 7
let streamQuality = 65
let captureMaxSize = 540
let captureBitrate = 1200000
const SCRCPY_PATH = parseArg('--scrcpy', args) || 'scrcpy'
const SCRCPY_SERVER_PATH = parseArg('--scrcpy-server', args) || process.env.SCRCPY_SERVER || 'D:/scrcpy/scrcpy-win64-v3.3.4/scrcpy-server'
const VIDEO_PORT = parseInt(parseArg('--video-port', args) || '27184', 10)
const RESOLUTION = parseArg('--resolution', args) || '1080x2248'
const [CONTROL_WIDTH, CONTROL_HEIGHT] = RESOLUTION.split('x').map(Number)
let controlVideoWidth = CONTROL_WIDTH
let controlVideoHeight = CONTROL_HEIGHT
const requestedCaptureMode = parseArg('--capture', args) || 'scrcpy_h264'
const INITIAL_CAPTURE_MODE = ['scrcpy_h264', 'scrcpy_gdigrab', 'screencap'].includes(requestedCaptureMode) ? requestedCaptureMode : 'scrcpy_h264'
const LOG_FILE = join(LOG_DIR, `agent-${DEVICE_ID.replace(/[:\/\\]/g, '_')}.log`)

if (!isTailscaleDeviceId(DEVICE_ID)) {
  console.error('Agent refused: --device must be a Tailscale IPv4 address in 100.64.0.0/10, optionally followed by :port')
  process.exit(1)
}

let ws = null
let running = true
let reconnectTimer = null
let frameCount = 0
let startupTime = Date.now()
let statsInterval = null

// --- Helpers ---
function parseArg(name, args) {
  const idx = args.indexOf(name)
  return idx >= 0 && idx < args.length - 1 ? args[idx + 1] : null
}

function isTailscaleDeviceId(value) {
  const match = String(value || '').match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})(?::\d+)?$/)
  if (!match) return false
  const octets = match.slice(1).map(Number)
  return octets.every(octet => octet >= 0 && octet <= 255) && octets[0] === 100 && octets[1] >= 64 && octets[1] <= 127
}

function log(...msgs) {
  const line = `[${new Date().toISOString()}] [${DEVICE_ID}] ${msgs.join(' ')}`
  console.log(line)
  try { writeFileSync(LOG_FILE, line + '\n', { flag: 'a' }) } catch {}
}

function runAdb(args, timeoutMs = 15000) {
  return new Promise(resolve => {
    const child = execFile(ADB_PATH, ['-s', DEVICE_ID, ...args], { timeout: timeoutMs, windowsHide: true }, (error, stdout, stderr) => {
      resolve({ ok: !error, output: [stdout, stderr].filter(Boolean).join('\n').trim(), error: error ? error.message : '' })
    })
    child.on('error', e => resolve({ ok: false, output: '', error: e.message }))
  })
}

// --- Screen capture ---
let captureMode = INITIAL_CAPTURE_MODE // 'scrcpy_h264' | 'scrcpy_gdigrab' | 'screencap'
let captureActive = false
let captureGeneration = 0
let captureTimer = null
let scrcpyProc = null
let gdigrabProc = null
let gdigrabWindowTitle = 'scrcpy'
let h264ShellProc = null
let h264Socket = null
let h264ControlSocket = null
let h264FfmpegProc = null
let h264ForwardPort = null
let directH264Enabled = false
let h264ConfigPacket = null
let h264AwaitingKeyframe = true

function startCapture() {
  if (!running || captureActive) return
  captureActive = true
  const generation = ++captureGeneration
  if (captureMode === 'screencap') {
    startScreencap()
    return
  }
  if (captureMode === 'scrcpy_h264') {
    startScrcpyH264(generation)
    return
  }
  captureMode = 'scrcpy_gdigrab'
  log('starting scrcpy + gdigrab capture...')
  startScrcpyGdigrab()
  // Fallback to screencap if no frames in 12s
  setTimeout(() => {
    if (frameCount === 0 && captureMode === 'scrcpy_gdigrab') {
      log('gdigrab/scrcpy failed, falling back to screencap')
      captureMode = 'screencap'
      killScrcpyGdigrab()
      startScreencap()
    }
  }, 12000)
}

function stopCapture() {
  captureActive = false
  captureGeneration++
  killScrcpyH264()
  killScrcpyGdigrab()
  if (captureTimer) { clearTimeout(captureTimer); captureTimer = null }
}

function killScrcpyH264() {
  if (h264Socket) { try { h264Socket.destroy() } catch {}; h264Socket = null }
  if (h264ControlSocket) { try { h264ControlSocket.destroy() } catch {}; h264ControlSocket = null }
  if (h264FfmpegProc) { try { h264FfmpegProc.kill('SIGTERM') } catch {}; h264FfmpegProc = null }
  if (h264ShellProc) { try { h264ShellProc.kill('SIGTERM') } catch {}; h264ShellProc = null }
  if (h264ForwardPort) {
    execFile(ADB_PATH, ['-s', DEVICE_ID, 'forward', '--remove', `tcp:${h264ForwardPort}`], { windowsHide: true }, () => {})
    h264ForwardPort = null
  }
}

function fallbackToScreencap(reason, generation = captureGeneration) {
  if (generation !== captureGeneration || !captureActive || captureMode !== 'scrcpy_h264') return
  log(`${reason}; falling back to screencap`)
  killScrcpyH264()
  captureMode = 'screencap'
  startScreencap()
}

function getQualityProfile(quality) {
  if (quality >= 80) return { maxSize: 720, bitrate: 2000000 }
  if (quality >= 55) return { maxSize: 540, bitrate: 1200000 }
  return { maxSize: 360, bitrate: 700000 }
}

// --- Method A: scrcpy H.264 over ADB, direct to WebCodecs or decoded to JPEG ---
async function startScrcpyH264(generation) {
  if (!existsSync(SCRCPY_SERVER_PATH)) {
    fallbackToScreencap(`scrcpy-server not found: ${SCRCPY_SERVER_PATH}`, generation)
    return
  }

  const frameCountAtStart = frameCount
  const scidHex = Math.floor(Math.random() * 0x7fffffff).toString(16)
  const socketName = `scrcpy_${scidHex}`
  h264ForwardPort = VIDEO_PORT

  log('starting low-latency scrcpy H.264 pipeline...')
  await runAdb(['forward', '--remove-all'], 8000)
  await runAdb(['shell', 'pkill', '-9', '-f', 'com.genymobile.scrcpy.Server'], 8000)
  await new Promise(resolve => setTimeout(resolve, 500))
  const pushed = await runAdb(['push', SCRCPY_SERVER_PATH, '/data/local/tmp/scrcpy-server'], 30000)
  if (generation !== captureGeneration || !captureActive || captureMode !== 'scrcpy_h264') return
  if (!pushed.ok) {
    fallbackToScreencap(`scrcpy-server push failed: ${pushed.error || pushed.output}`, generation)
    return
  }

  const serverCommand = 'CLASSPATH=/data/local/tmp/scrcpy-server app_process / com.genymobile.scrcpy.Server 3.3.4 ' +
    `scid=${scidHex} log_level=warn video=true audio=false control=true ` +
    `max_size=${captureMaxSize} video_bit_rate=${captureBitrate} max_fps=${Math.min(Math.max(captureFps, 5), 30)} tunnel_forward=true ` +
    'send_frame_meta=true send_device_meta=false send_dummy_byte=false send_codec_meta=true'

  h264ShellProc = spawn(ADB_PATH, ['-s', DEVICE_ID, 'shell', serverCommand], {
    stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true
  })
  h264ShellProc.stderr.on('data', data => {
    const message = data.toString().trim()
    if (message) log(`scrcpy-server: ${message.slice(0, 160)}`)
  })
  h264ShellProc.on('error', error => fallbackToScreencap(`scrcpy-server error: ${error.message}`, generation))
  h264ShellProc.on('exit', code => {
    log(`scrcpy-server exited (${code})`)
    fallbackToScreencap(`scrcpy-server exited (${code})`, generation)
  })

  await new Promise(resolve => setTimeout(resolve, 4000))
  if (generation !== captureGeneration || !captureActive || captureMode !== 'scrcpy_h264') return

  const forwarded = await runAdb(['forward', `tcp:${h264ForwardPort}`, `localabstract:${socketName}`], 8000)
  if (!forwarded.ok) {
    fallbackToScreencap(`ADB forward failed: ${forwarded.error || forwarded.output}`, generation)
    return
  }
  const forwardList = await runAdb(['forward', '--list'], 8000)
  log(`ADB forwards: ${forwardList.output || '(none)'}`)

  h264ConfigPacket = null
  h264AwaitingKeyframe = true
  if (!directH264Enabled) startH264Decoder(generation)
  let streamHeader = Buffer.alloc(0)
  let streamHeaderDone = false
  let packetBuffer = Buffer.alloc(0)
  let videoPacketCount = 0
  h264Socket = net.createConnection(h264ForwardPort, '127.0.0.1')
  h264Socket.on('connect', () => {
    log(`H.264 stream connected on tcp:${h264ForwardPort}`)
    h264ControlSocket = net.createConnection(h264ForwardPort, '127.0.0.1')
    h264ControlSocket.on('connect', () => log('scrcpy control channel connected'))
    h264ControlSocket.on('error', error => log(`scrcpy control channel error: ${error.message}`))
  })
  h264Socket.on('data', chunk => {
    if (!streamHeaderDone) log(`H.264 first chunk: ${chunk.length} bytes, ${chunk.subarray(0, 24).toString('hex')}`)
    if (!streamHeaderDone) {
      streamHeader = Buffer.concat([streamHeader, chunk])
      if (streamHeader.length < 12) return
      const hasCodecMetadata = streamHeader.subarray(0, 4).toString() === 'h264'
      if (hasCodecMetadata) {
        controlVideoWidth = streamHeader.readUInt32BE(4)
        controlVideoHeight = streamHeader.readUInt32BE(8)
      }
      chunk = streamHeader.subarray(hasCodecMetadata ? 12 : 0)
      streamHeader = Buffer.alloc(0)
      streamHeaderDone = true
      log(hasCodecMetadata ? 'scrcpy codec metadata accepted' : 'scrcpy stream has no codec metadata')
    }
    if (!chunk.length) return
    packetBuffer = Buffer.concat([packetBuffer, chunk])
    while (packetBuffer.length >= 12) {
      const ptsAndFlags = packetBuffer.readBigUInt64BE(0)
      const packetLength = packetBuffer.readUInt32BE(8)
      if (packetBuffer.length < 12 + packetLength) break
      const packet = packetBuffer.subarray(12, 12 + packetLength)
      packetBuffer = packetBuffer.subarray(12 + packetLength)
      const isConfig = (ptsAndFlags & (1n << 63n)) !== 0n
      const isKeyframe = (ptsAndFlags & (1n << 62n)) !== 0n
      const pts = ptsAndFlags & ((1n << 62n) - 1n)

      if (isConfig) {
        h264ConfigPacket = Buffer.from(packet)
        if (h264FfmpegProc?.stdin.writable) h264FfmpegProc.stdin.write(packet)
        continue
      }

      videoPacketCount++
      if (videoPacketCount <= 5) log(`H.264 packet #${videoPacketCount}: ${packet.length} bytes, key=${isKeyframe}`)
      if (directH264Enabled) {
        if (h264AwaitingKeyframe && !isKeyframe) continue
        const includeConfig = isKeyframe && h264ConfigPacket?.length
        const payload = includeConfig ? Buffer.concat([h264ConfigPacket, packet]) : packet
        const envelope = Buffer.allocUnsafe(17 + payload.length)
        envelope.write('H264', 0, 4, 'ascii')
        envelope[4] = (isKeyframe ? 1 : 0) | (includeConfig ? 2 : 0)
        envelope.writeBigUInt64BE(pts, 5)
        envelope.writeUInt16BE(controlVideoWidth, 13)
        envelope.writeUInt16BE(controlVideoHeight, 15)
        payload.copy(envelope, 17)
        if (ws?.readyState === WebSocket.OPEN) {
          try {
            ws.send(envelope, { binary: true })
            frameCount++
            h264AwaitingKeyframe = false
          } catch {}
        }
      } else if (h264FfmpegProc?.stdin.writable) {
        h264FfmpegProc.stdin.write(packet)
      }
    }
  })
  h264Socket.on('error', error => fallbackToScreencap(`H.264 socket error: ${error.message}`, generation))
  h264Socket.on('close', () => {
    fallbackToScreencap('H.264 socket closed', generation)
  })

  captureTimer = setTimeout(() => {
    captureTimer = null
    if (generation === captureGeneration && captureActive && captureMode === 'scrcpy_h264' && frameCount === frameCountAtStart) {
      fallbackToScreencap('H.264 produced no frames within 12s', generation)
    }
  }, 12000)
}

function startH264Decoder(generation) {
  if (h264FfmpegProc || directH264Enabled) return
  const ffmpegArgs = [
    '-loglevel', 'warning', '-flags', 'low_delay',
    '-framerate', String(Math.min(Math.max(captureFps, 5), 30)),
    '-probesize', '32', '-analyzeduration', '0',
    '-f', 'h264', '-i', 'pipe:0', '-an',
    '-fps_mode', 'passthrough', '-flush_packets', '1',
    '-f', 'image2pipe', '-vcodec', 'mjpeg', '-q:v', String(jpegQuality), 'pipe:1'
  ]
  h264FfmpegProc = spawn('ffmpeg', ffmpegArgs, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
  h264FfmpegProc.stdin.on('error', () => {})
  h264FfmpegProc.stderr.on('data', data => {
    const message = data.toString().trim()
    if (message) log(`ffmpeg: ${message.slice(0, 160)}`)
  })

  let buffer = Buffer.alloc(0)
  const jpegStart = Buffer.from([0xFF, 0xD8])
  const jpegEnd = Buffer.from([0xFF, 0xD9])
  h264FfmpegProc.stdout.on('data', chunk => {
    buffer = Buffer.concat([buffer, chunk])
    while (buffer.length > 2) {
      const start = buffer.indexOf(jpegStart)
      if (start === -1) { buffer = Buffer.alloc(0); break }
      if (start > 0) { buffer = buffer.subarray(start); continue }
      const end = buffer.indexOf(jpegEnd, 2)
      if (end === -1) break
      const frame = buffer.subarray(0, end + 2)
      buffer = buffer.subarray(end + 2)
      if (ws?.readyState === WebSocket.OPEN && ws.bufferedAmount < 128 * 1024) {
        try { ws.send(frame, { binary: true }); frameCount++ } catch {}
      }
    }
  })
  const decoder = h264FfmpegProc
  h264FfmpegProc.on('error', error => {
    if (h264FfmpegProc === decoder && !directH264Enabled) fallbackToScreencap(`ffmpeg error: ${error.message}`, generation)
  })
  h264FfmpegProc.on('exit', code => {
    if (h264FfmpegProc === decoder) {
      h264FfmpegProc = null
      if (!directH264Enabled) fallbackToScreencap(`ffmpeg exited (${code})`, generation)
    }
  })
}

function setDirectH264(enabled) {
  const next = Boolean(enabled)
  if (next === directH264Enabled) return
  directH264Enabled = next
  h264AwaitingKeyframe = true
  if (captureActive && captureMode === 'scrcpy_h264' && h264ConfigPacket?.length) {
    log(`stream mode changed to ${directH264Enabled ? 'direct H.264' : 'JPEG'}; restarting encoder for a fresh keyframe`)
    stopCapture()
    captureMode = 'scrcpy_h264'
    startCapture()
    return
  }
  if (directH264Enabled) {
    if (h264FfmpegProc) {
      const decoder = h264FfmpegProc
      h264FfmpegProc = null
      try { decoder.kill('SIGTERM') } catch {}
    }
    log('stream mode: direct H.264 for browser WebCodecs')
  } else {
    log('stream mode: JPEG compatibility fallback')
    if (captureActive && captureMode === 'scrcpy_h264') {
      startH264Decoder(captureGeneration)
      if (h264ConfigPacket?.length && h264FfmpegProc?.stdin.writable) h264FfmpegProc.stdin.write(h264ConfigPacket)
    }
  }
}

function killScrcpyGdigrab() {
  if (scrcpyProc) { try { scrcpyProc.kill('SIGTERM') } catch {}; scrcpyProc = null }
  if (gdigrabProc) { try { gdigrabProc.kill('SIGTERM') } catch {}; gdigrabProc = null }
}

// --- Method A: scrcpy window + ffmpeg gdigrab ---
function startScrcpyGdigrab() {
  killScrcpyGdigrab()
  log('starting scrcpy...')

  const sArgs = ['-s', DEVICE_ID, '--stay-awake', '--max-fps', '15', '--no-audio', '-b', '2M']
  try {
    scrcpyProc = spawn(SCRCPY_PATH, sArgs, {
      stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true
    })
    scrcpyProc.stderr.on('data', () => {})
    scrcpyProc.on('exit', (code) => {
      log(`scrcpy exited (${code})`)
      scrcpyProc = null
      if (captureMode === 'scrcpy_gdigrab' && running) {
        setTimeout(() => startScrcpyGdigrab(), 3000)
      }
    })
    // Wait for window, then start gdigrab
    setTimeout(() => {
      if (!running || captureMode !== 'scrcpy_gdigrab') return
      // Detect window title from device model
      try {
        const m = execFileSync(ADB_PATH, ['-s', DEVICE_ID, 'shell', 'getprop', 'ro.product.model'], { timeout: 5000, windowsHide: true, encoding: 'utf8' }).trim()
        if (m) gdigrabWindowTitle = m
      } catch {}
      log(`gdigrab targeting: "${gdigrabWindowTitle}"`)
      startGdigrab()
    }, 5000)
  } catch (e) {
    log(`scrcpy failed: ${e.message}, fallback to screencap`)
    captureMode = 'screencap'
    startScreencap()
  }
}

function startGdigrab() {
  if (gdigrabProc) return
  const ff = ['-f', 'gdigrab', '-i', `title=${gdigrabWindowTitle}`, '-f', 'image2pipe', '-vcodec', 'mjpeg', '-q:v', '3', '-r', '5', '-']
  try {
    gdigrabProc = spawn('ffmpeg', ff, { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true })
    let buf = Buffer.alloc(0)
    const jpegStart = Buffer.from([0xFF, 0xD8])
    const jpegEnd = Buffer.from([0xFF, 0xD9])
    gdigrabProc.stdout.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk])
      while (buf.length > 2) {
        const si = buf.indexOf(jpegStart)
        if (si === -1) { buf = Buffer.alloc(0); break }
        if (si > 0) { buf = buf.slice(si); continue }
        const ei = buf.indexOf(jpegEnd, 2)
        if (ei === -1) break
        const frame = buf.slice(0, ei + 2)
        buf = buf.slice(ei + 2)
        if (ws?.readyState === WebSocket.OPEN) {
          try { ws.send(frame, { binary: true }); frameCount++ } catch {}
        }
      }
    })
    gdigrabProc.on('exit', (code) => {
      log(`gdigrab exit (${code}), restarting...`)
      gdigrabProc = null
      if (captureMode === 'scrcpy_gdigrab' && running) {
        setTimeout(() => startGdigrab(), 2000)
      }
    })
    gdigrabProc.on('error', (e) => {
      log(`gdigrab error: ${e.message}`)
      if (captureMode === 'scrcpy_gdigrab') { captureMode = 'screencap'; startScreencap() }
    })
    log('gdigrab running')
  } catch (e) {
    log(`ffmpeg failed: ${e.message}`)
    if (captureMode === 'scrcpy_gdigrab') { captureMode = 'screencap'; startScreencap() }
  }
}

// --- Method B: ADB screencap fallback ---
async function startScreencap() {
  log('using screencap fallback')
  const loop = async () => {
    if (!running || !captureActive || captureMode !== 'screencap') return
    try {
      const stdout = execFileSync(ADB_PATH, ['-s', DEVICE_ID, 'exec-out', 'screencap', '-p'], {
        timeout: 15000, windowsHide: true, maxBuffer: 10 * 1024 * 1024
      })
      if (stdout?.length > 100 && ws?.readyState === WebSocket.OPEN) {
        ws.send(Buffer.from(stdout), { binary: true })
        frameCount++
      }
    } catch {}
    if (running && captureActive && captureMode === 'screencap') setImmediate(loop)
  }
  loop()
}

function getStats() {
  return {
    deviceId: DEVICE_ID,
    running,
    connected: ws?.readyState === WebSocket.OPEN,
    fps: captureFps,
    framesSent: frameCount,
    resolution: RESOLUTION,
    pipeline: captureMode === 'scrcpy_gdigrab' ? 'scrcpy+gdigrab' : captureMode === 'scrcpy_h264' ? (directH264Enabled ? 'scrcpy-h264+webcodecs' : 'scrcpy-h264+ffmpeg') : captureMode,
    uptime: Math.floor((Date.now() - startupTime) / 1000)
  }
}

// --- Reconnect ---
function scheduleReconnect() {
  if (reconnectTimer) return
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null
    log('reconnecting...')
    connect()
  }, 3000)
}

// --- Signaling ---
function connect() {
  if (ws) { try { ws.terminate() } catch {}; ws = null }

  log(`connecting to signaling: ${SIGNALING_URL}`)
  try {
    ws = new WebSocket(SIGNALING_URL, {
      headers: API_TOKEN ? { Authorization: `Bearer ${API_TOKEN}` } : {}
    })
  } catch (e) {
    log('WebSocket creation failed:', e.message)
    scheduleReconnect()
    return
  }

  ws.on('open', () => {
    log('connected to signaling')
    ws.send(JSON.stringify({
      type: 'register',
      deviceId: DEVICE_ID,
      info: { model: 'ADB Agent', androidVersion: 'unknown', resolution: RESOLUTION, serial: DEVICE_ID },
      platform: process.platform
    }))

    // Start capture
    startCapture()

    // Stats heartbeat
    if (statsInterval) clearInterval(statsInterval)
    statsInterval = setInterval(() => {
      if (ws?.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'metrics', data: getStats() }))
      }
    }, 10000)
  })

  ws.on('message', (raw, isBinary) => {
    if (isBinary) return  // binary = screen frame echo, ignore
    let msg
    try { msg = JSON.parse(raw.toString()) } catch { return }

    switch (msg.type) {
      case 'viewer_requested':
        if (msg.directH264 && directH264Enabled && captureActive && captureMode === 'scrcpy_h264' && h264ConfigPacket?.length) {
          log('new WebCodecs viewer joined; restarting encoder for a fresh keyframe')
          stopCapture()
          captureMode = 'scrcpy_h264'
          startCapture()
        } else {
          setDirectH264(msg.directH264)
        }
        log(`viewer requested stream (${msg.directH264 ? 'WebCodecs' : 'JPEG'})`)
        break
      case 'stream_mode':
        setDirectH264(msg.directH264)
        break
      case 'touch':
        handleScreenInput(msg.x, msg.y, msg.action, msg.pointerId)
        break
      case 'key':
        handleKeyEvent(msg.key)
        break
      case 'command':
        if (msg.command) runAdb(msg.command.split(/\s+/)).catch(() => {})
        break
      case 'stream_settings': {
        const nextFps = Math.min(30, Math.max(5, Number(msg.settings?.fps) || captureFps))
        const quality = Math.min(100, Math.max(0, Number(msg.settings?.quality) || streamQuality))
        const nextJpegQuality = Math.min(15, Math.max(2, Math.round(16 - quality * 0.14)))
        const nextProfile = getQualityProfile(quality)
        if (nextFps !== captureFps || nextJpegQuality !== jpegQuality || nextProfile.maxSize !== captureMaxSize) {
          captureFps = nextFps
          jpegQuality = nextJpegQuality
          streamQuality = quality
          captureMaxSize = nextProfile.maxSize
          captureBitrate = nextProfile.bitrate
          log(`stream settings updated: ${captureFps}fps, ${captureMaxSize}p, ${Math.round(captureBitrate / 1000)}kbps, jpeg q=${jpegQuality}`)
          stopCapture()
          captureMode = 'scrcpy_h264'
          startCapture()
        }
        break
      }
      case 'error':
        log('signaling error:', msg.message)
        break
    }
  })

  ws.on('close', (code, reason) => {
    log('signaling closed:', code, reason?.toString() || '')
    stopCapture()
    if (statsInterval) { clearInterval(statsInterval); statsInterval = null }
    ws = null
    if (running) scheduleReconnect()
  })

  ws.on('error', (e) => log('WebSocket error:', e.message))
}

// --- Input handling ---
function writeUInt64BE(buffer, value, offset) {
  buffer.writeBigUInt64BE(BigInt.asUintN(64, BigInt(value)), offset)
}

function sendScrcpyTouch(x, y, action, pointerId = 0) {
  if (!h264ControlSocket?.writable) return false
  const actionCodes = { down: 0, up: 1, move: 2, cancel: 3 }
  const actionCode = actionCodes[action]
  if (actionCode == null) return false
  const buffer = Buffer.alloc(32)
  buffer[0] = 2
  buffer[1] = actionCode
  writeUInt64BE(buffer, pointerId, 2)
  buffer.writeInt32BE(Math.round(x * controlVideoWidth / CONTROL_WIDTH), 10)
  buffer.writeInt32BE(Math.round(y * controlVideoHeight / CONTROL_HEIGHT), 14)
  buffer.writeUInt16BE(controlVideoWidth, 18)
  buffer.writeUInt16BE(controlVideoHeight, 20)
  buffer.writeUInt16BE(action === 'up' || action === 'cancel' ? 0 : 0xffff, 22)
  buffer.writeUInt32BE(0, 24)
  buffer.writeUInt32BE(0, 28)
  h264ControlSocket.write(buffer)
  return true
}

function sendScrcpyKey(keycode) {
  if (!h264ControlSocket?.writable) return false
  for (const action of [0, 1]) {
    const buffer = Buffer.alloc(14)
    buffer[0] = 0
    buffer[1] = action
    buffer.writeUInt32BE(keycode, 2)
    buffer.writeUInt32BE(0, 6)
    buffer.writeUInt32BE(0, 10)
    h264ControlSocket.write(buffer)
  }
  return true
}

async function handleScreenInput(x, y, action, pointerId) {
  if (x == null || y == null) return
  if (sendScrcpyTouch(x, y, action || 'down', pointerId || 0)) return
  const rx = Math.round(x); const ry = Math.round(y)
  const cmd = action === 'down' ? `input touchscreen touchdown ${pointerId || 1} ${rx} ${ry}`
    : action === 'move' ? `input touchscreen touchmove ${pointerId || 1} ${rx} ${ry}`
    : action === 'up' ? `input touchscreen touchup ${pointerId || 1}`
    : `input tap ${rx} ${ry}`
  const r = await runAdb(cmd.split(/\s+/))
  if (!r.ok) log(`touch error: ${r.error}`)
}

async function handleKeyEvent(key) {
  const m = { home: 'KEYCODE_HOME', back: 'KEYCODE_BACK', menu: 'KEYCODE_MENU', power: 'KEYCODE_POWER', volup: 'KEYCODE_VOLUME_UP', voldown: 'KEYCODE_VOLUME_DOWN', enter: 'KEYCODE_ENTER', space: 'KEYCODE_SPACE', del: 'KEYCODE_DEL', up: 'KEYCODE_DPAD_UP', down: 'KEYCODE_DPAD_DOWN', app_switch: 'KEYCODE_APP_SWITCH', camera: 'KEYCODE_CAMERA', settings: 'KEYCODE_SETTINGS' }
  const keycodes = { home: 3, back: 4, menu: 82, power: 26, volup: 24, voldown: 25, enter: 66, space: 62, del: 67, up: 19, down: 20, app_switch: 187, camera: 27, settings: 176 }
  const normalizedKey = key?.toLowerCase()
  if (keycodes[normalizedKey] && sendScrcpyKey(keycodes[normalizedKey])) return
  const kc = m[normalizedKey] || (key?.startsWith('KEYCODE_') ? key : null)
  if (!kc) { log(`unknown key: ${key}`); return }
  const r = await runAdb(['shell', 'input', 'keyevent', kc])
  if (!r.ok) log(`key error: ${r.error}`)
}

// --- Startup ---
log('========================================')
log(`Agent starting for device: ${DEVICE_ID}`)
log(`Signaling: ${SIGNALING_URL}`)
log(`ADB: ${ADB_PATH}`)
log(`scrcpy: ${SCRCPY_PATH}`)
log(`Target FPS: ${captureFps}`)
log(`Resolution: ${RESOLUTION}`)
log(`Log file: ${LOG_FILE}`)
log('========================================')

runAdb(['get-state']).then(r => {
  if (!r.ok) {
    log(`WARNING: ADB device ${DEVICE_ID} not reachable. ${r.error}`)
    log('Run: adb connect <phone-ip>:5555')
  } else {
    log(`ADB device state: ${r.output}`)
  }
  connect()
})

// --- Graceful shutdown ---
process.on('SIGINT', () => {
  log('shutting down...')
  running = false
  stopCapture()
  if (statsInterval) clearInterval(statsInterval)
  if (reconnectTimer) clearTimeout(reconnectTimer)
  if (ws) { try { ws.close() } catch {} }
  setTimeout(() => process.exit(0), 500)
})
process.on('SIGTERM', () => process.emit('SIGINT'))

// --- REPL ---
const rl = createInterface({ input: process.stdin, output: process.stdout })
rl.on('line', (line) => {
  const t = line.trim().toLowerCase()
  if (t === 'stats') console.log(JSON.stringify(getStats(), null, 2))
  else if (t === 'quit' || t === 'exit') process.emit('SIGINT')
  else if (t.startsWith('adb ')) runAdb(t.slice(4).split(/\s+/)).then(r => console.log(r.output || r.error))
  else if (t) console.log('Commands: stats, adb <args>, quit')
})
console.log(`\nAgent running. Type 'stats' for status, 'quit' to exit.`)
