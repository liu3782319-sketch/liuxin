// WebSocket signaling client for ScrcpyOverWebRTC
const SIGNALING_URL = import.meta.env.VITE_SIGNALING_URL || `${location.protocol === 'https:' ? 'wss:' : 'ws:'}//${location.host}/ws`

let ws = null
let reconnectTimer = null
let callbacks = {
  onFrame: null,         // (blobUrl: string, deviceId?: string) => void
  onH264Packet: null,    // (packet: object, deviceId?: string) => void
}
let lastFrameDeviceId = null  // tracks which device the next binary frame belongs to
const requestedDevices = new Set()

const SIGNALING_EVENTS = {
  onOpen: null,        // () => void
  onClose: null,       // (reason: string) => void
  onError: null,       // (err: string) => void
  onRegistered: null,  // (deviceId: string) => void
  onOffer: null,       // (sdp: RTCSessionDescriptionInit) => void
  onAnswer: null,      // (sdp: RTCSessionDescriptionInit) => void
  onCandidate: null,   // (candidate: RTCIceCandidateInit) => void
  onStreamReady: null, // (stream: MediaStream) => void
  onAgentStatus: null, // (deviceId: string, online: boolean) => void
  onMessage: null      // (msg: object) => void
}

export function setSignalingCallbacks(cbs) {
  Object.assign(callbacks, cbs)
}

export function getSignalingState() {
  if (!ws) return 'disconnected'
  switch (ws.readyState) {
    case 0: return 'connecting'
    case 1: return 'connected'
    case 2: return 'closing'
    case 3: return 'disconnected'
    default: return 'unknown'
  }
}

export function connectSignaling() {
  if (ws && (ws.readyState === 0 || ws.readyState === 1)) return

  try {
    ws = new WebSocket(SIGNALING_URL)
    ws.binaryType = 'arraybuffer'
  } catch (e) {
    callbacks.onError?.(`WebSocket init failed: ${e.message}`)
    scheduleReconnect()
    return
  }

  ws.onopen = () => {
    console.log('[signaling] connected')
    if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null }
    callbacks.onOpen?.()
    // Re-subscribe after a server restart or transient network disconnect.
    for (const deviceId of requestedDevices) {
      ws.send(JSON.stringify({ type: 'request', deviceId, viewerId: 'browser', directH264: true }))
    }
  }

  ws.onclose = (e) => {
    console.log('[signaling] closed:', e.code, e.reason)
    callbacks.onClose?.(e.reason || `code ${e.code}`)
    ws = null
    scheduleReconnect()
  }

  ws.onerror = () => {
    callbacks.onError?.('WebSocket error')
  }

  ws.onmessage = async (e) => {
    // --- Binary frame (screen capture from agent) ---
    if (e.data instanceof Blob || e.data instanceof ArrayBuffer) {
      try {
        const data = e.data instanceof ArrayBuffer ? e.data : await e.data.arrayBuffer()
        const bytes = new Uint8Array(data)
        if (bytes.length >= 17 && bytes[0] === 0x48 && bytes[1] === 0x32 && bytes[2] === 0x36 && bytes[3] === 0x34) {
          const view = new DataView(data)
          callbacks.onH264Packet?.({
            key: (bytes[4] & 1) !== 0,
            hasConfig: (bytes[4] & 2) !== 0,
            timestamp: view.getBigUint64(5, false),
            width: view.getUint16(13, false),
            height: view.getUint16(15, false),
            data: bytes.slice(17)
          }, lastFrameDeviceId)
          return
        }
        const blob = new Blob([data], { type: 'image/jpeg' })
        const url = URL.createObjectURL(blob)
        callbacks.onFrame?.(url, lastFrameDeviceId)
      } catch (err) {
        console.warn('[signaling] frame error:', err)
      }
      return
    }

    // --- Text message ---
    let msg
    try { msg = JSON.parse(e.data) } catch { return }

    // Track frame device ID from header
    if (msg.type === 'frame_header') {
      lastFrameDeviceId = msg.deviceId
      return
    }

    callbacks.onMessage?.(msg)

    switch (msg.type) {
      case 'registered':
        callbacks.onRegistered?.(msg.deviceId)
        break
      case 'offer':
        callbacks.onOffer?.(msg)
        break
      case 'answer':
        callbacks.onAnswer?.(msg)
        break
      case 'candidate':
        callbacks.onCandidate?.(msg.candidate)
        break
      case 'error':
        callbacks.onError?.(msg.message)
        break
      case 'requested':
        console.log('[signaling] stream requested')
        break
    }
  }
}

export function disconnectSignaling() {
  if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null }
  if (ws) {
    ws.onclose = null // prevent reconnect on intentional close
    ws.close()
    ws = null
  }
  callbacks.onClose?.('disconnected')
}

function scheduleReconnect() {
  if (reconnectTimer) return
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null
    console.log('[signaling] reconnecting...')
    connectSignaling()
  }, 3000)
}

// --- Messaging ---
export function sendSignaling(msg) {
  if (ws?.readyState === 1) {
    ws.send(JSON.stringify(msg))
    return true
  }
  return false
}

export function registerWithSignaling(deviceId, info) {
  return sendSignaling({ type: 'register', deviceId, info, viewerId: 'browser' })
}

export function requestDeviceStream(deviceId, directH264 = false) {
  requestedDevices.add(deviceId)
  return sendSignaling({ type: 'request', deviceId, viewerId: 'browser', directH264: Boolean(directH264) })
}

export function setDirectH264(deviceId, enabled) {
  return sendSignaling({ type: 'stream_mode', deviceId, directH264: Boolean(enabled) })
}

export function updateStreamSettings(deviceIds, settings) {
  return sendSignaling({ type: 'stream_settings', deviceIds, settings })
}

export function sendDeviceTouch(deviceId, x, y, action, pointerId = 0) {
  return sendSignaling({ type: 'touch', deviceId, x, y, action, pointerId })
}

export function sendDeviceKey(deviceId, key) {
  return sendSignaling({ type: 'key', deviceId, key })
}

export function sendIceCandidate(to, candidate) {
  return sendSignaling({ type: 'candidate', to, candidate })
}

export function sendSdpAnswer(to, sdp) {
  return sendSignaling({ type: 'answer', to, sdp })
}

// --- WebRTC PeerConnection (browser side) ---
let pc = null
let pendingCandidates = []

export function createViewerConnection(deviceId) {
  if (pc) {
    pc.close()
    pc = null
  }
  pendingCandidates = []

  const config = {
    iceServers: [{ urls: 'stun:stun.l.google.com:19302' }]
  }

  pc = new RTCPeerConnection(config)

  pc.onicecandidate = (e) => {
    if (e.candidate) {
      sendIceCandidate(deviceId, e.candidate.toJSON())
    }
  }

  pc.ontrack = (e) => {
    callbacks.onStreamReady?.(e.streams[0])
  }

  pc.onconnectionstatechange = () => {
    console.log('[webrtc] state:', pc.connectionState)
    if (pc.connectionState === 'failed' || pc.connectionState === 'disconnected') {
      callbacks.onError?.(`WebRTC ${pc.connectionState}`)
    }
  }

  return pc
}

export async function handleOffer(msg) {
  if (!pc) createViewerConnection(msg.from)
  try {
    await pc.setRemoteDescription(new RTCSessionDescription({ type: 'offer', sdp: msg.sdp }))
    const answer = await pc.createAnswer()
    await pc.setLocalDescription(answer)
    sendSdpAnswer(msg.from, answer)

    // Flush any pending candidates
    for (const c of pendingCandidates) {
      try { await pc.addIceCandidate(new RTCIceCandidate(c)) } catch {}
    }
    pendingCandidates = []
  } catch (e) {
    callbacks.onError?.(`SDP handling error: ${e.message}`)
  }
}

export async function handleAnswer(msg) {
  if (!pc) return
  try {
    await pc.setRemoteDescription(new RTCSessionDescription({ type: 'answer', sdp: msg.sdp }))
    for (const c of pendingCandidates) {
      try { await pc.addIceCandidate(new RTCIceCandidate(c)) } catch {}
    }
    pendingCandidates = []
  } catch (e) {
    callbacks.onError?.(`answer error: ${e.message}`)
  }
}

export async function handleCandidate(candidate) {
  if (!pc || !pc.remoteDescription) {
    pendingCandidates.push(candidate)
    return
  }
  try {
    await pc.addIceCandidate(new RTCIceCandidate(candidate))
  } catch {}
}

export function closeViewerConnection() {
  if (pc) { pc.close(); pc = null }
  pendingCandidates = []
}

// Auto-connect on module load
connectSignaling()
