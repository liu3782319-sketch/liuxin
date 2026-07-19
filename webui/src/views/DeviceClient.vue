<template>
  <div class="client-page">
    <div class="client-toolbar">
      <button class="btn btn-secondary" @click="$router.push('/')">返回列表</button>
      <div class="client-title">
        <div class="dot-live" :class="{ connected: statusText === '已连接' }"></div>
        <span>{{ device?.info?.model || id }}</span>
        <span class="badge" :class="statusBadgeClass">{{ statusText }}</span>
      </div>
      <div class="client-toolbar-right">
        <button class="btn-icon" title="截图" :disabled="!connected" @click="takeScreenshot">截图</button>
        <button class="btn-icon" title="录屏" :disabled="!connected" @click="mockAction('录屏')">录屏</button>
        <button class="btn-icon" title="全屏" @click="toggleFs">全屏</button>
        <button class="btn" :class="connected ? 'btn-danger' : 'btn-primary'" @click="toggleConnection">
          {{ connected ? '断开' : '连接' }}
        </button>
      </div>
    </div>

    <div class="client-body" :class="{ fullscreen }">
      <div class="client-stage">
        <!-- WebRTC video element (for future real WebRTC stream) -->
        <video v-show="connected && streamActive && signalingState === 'connected'" ref="videoEl" class="webrtc-video" autoplay playsinline muted></video>

        <!-- Frame-based screen stream (agent pushes JPEG frames) -->
        <img v-show="connected && !streamActive && hasFrame" :src="currentFrameUrl" class="webrtc-video frame-stream" @mousedown="onTouchDown" @mousemove="onTouchMove" @mouseup="onTouchUp" />

        <!-- Mock phone surface when disconnected -->
        <div v-show="!connected" class="phone-stage">
          <div class="phone-shell">
            <div class="phone-notch"></div>
            <div class="phone-screen" @click="onScreenClick" @mousedown="onTouchDown" @mousemove="onTouchMove" @mouseup="onTouchUp">
              <div class="screen-grid"></div>
              <div class="status-bar">
                <span>{{ now }}</span>
                <span>5G · 100%</span>
              </div>
              <div class="screen-content">
                <div class="app-row">
                  <div v-for="i in 8" :key="i" class="app-tile">
                    <div class="app-ico" :style="{ background: appColors[i - 1] }"></div>
                    <div class="app-name">App{{ i }}</div>
                  </div>
                </div>
                <div class="dock">
                  <div v-for="i in 4" :key="'dock-' + i" class="app-tile small">
                    <div class="app-ico" :style="{ background: appColors[i + 6] }"></div>
                  </div>
                </div>
              </div>
              <div v-if="showHint" class="screen-hint">{{ hintText }}</div>
            </div>
          </div>
        </div>

        <!-- Loading overlay -->
        <div v-if="loading" class="loading-overlay">
          <div class="spinner"></div>
          <span>{{ loadingText }}</span>
        </div>

        <!-- Error toast -->
        <div v-if="error" class="error-toast">
          <span>{{ error }}</span>
          <button class="btn-mini" @click="error = ''">✕</button>
        </div>
      </div>

      <div class="client-control">
        <div class="ctrl-section">
          <div class="ctrl-section-title">实时参数</div>
          <div class="param-grid">
            <div class="param">
              <div class="param-label">延迟</div>
              <div class="param-val">{{ settings.latency }}<small>ms</small></div>
            </div>
            <div class="param">
              <div class="param-label">码率</div>
              <div class="param-val">{{ settings.bitrate }}<small>Mbps</small></div>
            </div>
            <div class="param">
              <div class="param-label">帧率</div>
              <div class="param-val">{{ settings.fps }}<small>fps</small></div>
            </div>
            <div class="param">
              <div class="param-label">分辨率</div>
              <div class="param-val small">{{ device?.info?.resolution || '-' }}</div>
            </div>
          </div>
        </div>

        <div class="ctrl-section">
          <div class="ctrl-section-title">画面设置</div>
          <div class="row">
            <span>分辨率</span>
            <select v-model="settings.resolution" class="select">
              <option>720x1280</option>
              <option>1080x1920</option>
              <option>1080x2400</option>
              <option>1440x3200</option>
            </select>
          </div>
          <div class="row">
            <span>码率</span>
            <input v-model.number="settings.bitrate" type="range" min="1" max="20" />
            <span class="num-val">{{ settings.bitrate }}</span>
          </div>
          <div class="row">
            <span>帧率</span>
            <input v-model.number="settings.fps" type="range" min="15" max="120" step="5" />
            <span class="num-val">{{ settings.fps }}</span>
          </div>
          <div class="row">
            <span>动态码率</span>
            <div class="toggle" :class="{ on: settings.bwe }" @click="settings.toggleBwe(); pushSettings()"></div>
          </div>
          <div class="row">
            <span>音频传输</span>
            <div class="toggle" :class="{ on: settings.audio }" @click="settings.toggleAudio(); pushSettings()"></div>
          </div>
        </div>

        <div class="ctrl-section">
          <div class="ctrl-section-title">按键映射</div>
          <div class="keymap-grid">
            <button v-for="k in keymap" :key="k" class="keycap" @click="sendKey(k)" :disabled="!connected">{{ k }}</button>
          </div>
        </div>

        <div class="ctrl-section">
          <div class="ctrl-section-title">ADB 终端</div>
          <div class="term-output">
            <div v-for="(line, i) in terminalLines" :key="i">
              <span class="prompt">$</span> <span class="cmd">{{ line.cmd }}</span>
              <div class="out">{{ line.out }}</div>
            </div>
            <div><span class="prompt">$</span> <span class="cmd">_</span><span class="cursor"></span></div>
          </div>
          <div class="command-row">
            <input v-model="command" type="text" :placeholder="adbPlaceholder" @keydown.enter="sendCommand" :disabled="sendingCmd" />
            <button class="btn btn-secondary" @click="sendCommand" :disabled="sendingCmd">{{ sendingCmd ? '发送中...' : '发送' }}</button>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup>
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import { useDeviceStore } from '@/stores/devices'
import { useSettingsStore } from '@/stores/settings'
import { sendAdbCommand, connectDevice, disconnectDevice, sendTouchEvent, sendKeyEvent, updateSessionSettings } from '@/services/control'
import {
  connectSignaling, disconnectSignaling, setSignalingCallbacks,
  requestDeviceStream, registerWithSignaling, createViewerConnection,
  handleOffer, handleAnswer, handleCandidate, closeViewerConnection
} from '@/services/signaling'

const route = useRoute()
const deviceStore = useDeviceStore()
const settings = useSettingsStore()

const id = computed(() => route.params.id)
const device = computed(() => deviceStore.devices.find(d => d.id === id.value))
const connected = computed(() => deviceStore.activeDeviceId === id.value && deviceStore.activeDeviceStatus === 'connected')

const fullscreen = ref(false)
const showHint = ref(false)
const hintText = ref('')
const now = ref('')
const command = ref('adb shell input keyevent KEYCODE_HOME')
const terminalLines = ref([])
const sendingCmd = ref(false)
const loading = ref(false)
const loadingText = ref('')
const error = ref('')
const videoEl = ref(null)
const pointerDown = ref(false)

const statusText = computed(() => {
  if (!deviceStore.activeDeviceId) return '未连接'
  if (deviceStore.activeDeviceStatus === 'connecting') return '握手中'
  if (deviceStore.activeDeviceStatus === 'connected') return '已连接'
  return '空闲'
})

const statusBadgeClass = computed(() => {
  if (statusText.value === '已连接') return 'badge-green'
  if (statusText.value === '握手中') return 'badge-blue'
  return 'badge-gray'
})

const adbPlaceholder = computed(() => {
  return connected.value
    ? 'adb shell input keyevent KEYCODE_HOME'
    : '连接设备后可用 ADB 终端'
})

const appColors = ['#4f8cff', '#22c55e', '#f59e0b', '#ef4444', '#8b5cf6', '#06b6d4', '#ec4899', '#10b981', '#f97316', '#3b82f6', '#a855f7']
const keymap = ['Home', 'Back', 'Menu', 'Power', 'Vol+', 'Vol-']

// WebRTC / Signaling
const streamActive = ref(false)
const signalingState = ref('disconnected')
const currentFrameUrl = ref('')
const hasFrame = ref(false)
let lastFrameUrl = ''

let timer = null
let metricsTimer = null
let signalingStarted = false

// Watch connection status → start/stop signaling
watch(() => deviceStore.activeDeviceStatus, (status) => {
  if (status === 'connected' && id.value && !signalingStarted) {
    startSignaling()
  } else if (status !== 'connected' && status !== 'connecting' && signalingStarted) {
    stopSignaling()
  }
})

function updateClock() {
  const d = new Date()
  now.value = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

onMounted(async () => {
  await deviceStore.loadDevices()
  // Set up signaling callbacks
  setSignalingCallbacks({
    onOpen: () => { signalingState.value = 'connected' },
    onClose: () => { signalingState.value = 'disconnected'; streamActive.value = false; hasFrame.value = false },
    onError: (msg) => { error.value = `信令: ${msg}` },
    onFrame: (blobUrl) => {
      // Revoke previous frame URL to avoid memory leak
      if (lastFrameUrl) URL.revokeObjectURL(lastFrameUrl)
      lastFrameUrl = blobUrl
      currentFrameUrl.value = blobUrl
      hasFrame.value = true
      streamActive.value = false // frame mode, not WebRTC mode
    },
    onRegistered: () => {
      // Registered as viewer — request stream
      if (id.value) requestDeviceStream(id.value)
    },
    onStreamReady: (stream) => {
      if (videoEl.value) {
        videoEl.value.srcObject = stream
        streamActive.value = true
        showHint.value = true
        hintText.value = '视频流已接入'
        setTimeout(() => { showHint.value = false }, 3000)
      }
    },
    onOffer: (msg) => handleOffer(msg),
    onAnswer: (msg) => handleAnswer(msg),
    onCandidate: (candidate) => handleCandidate(candidate),
    onMessage: (msg) => {
      // Track signaling state
    }
  })
  updateClock()
  timer = setInterval(updateClock, 1000)
})

onUnmounted(() => {
  clearInterval(timer)
  clearInterval(metricsTimer)
  stopSignaling()
})

function startSignaling() {
  if (signalingStarted) return
  signalingStarted = true
  signalingState.value = 'connecting'
  connectSignaling()
  // Register as viewer for this device
  registerWithSignaling(id.value, {
    viewerId: 'browser',
    type: 'viewer'
  })
}

function stopSignaling() {
  signalingStarted = false
  signalingState.value = 'disconnected'
  streamActive.value = false
  closeViewerConnection()
  disconnectSignaling()
}

async function toggleConnection() {
  error.value = ''
  if (connected.value || deviceStore.activeDeviceStatus === 'connecting') {
    await doDisconnect()
  } else {
    await doConnect()
  }
}

async function doConnect() {
  loading.value = true
  loadingText.value = '正在连接...'
  deviceStore.activeDeviceStatus = 'connecting'

  try {
    const result = await connectDevice(id.value)
    if (!result.ok && !result.mock) throw new Error(result.output || '连接失败')

    deviceStore.activeDeviceId = id.value
    deviceStore.activeDeviceStatus = 'connected'
    showHint.value = true
    hintText.value = result.mock ? '已连接（mock）' : '已连接'
    terminalLines.value.push({ cmd: 'connect', out: result.output || 'ok' })
  } catch (e) {
    error.value = `连接失败: ${e.message}`
    deviceStore.activeDeviceStatus = 'idle'
  } finally {
    loading.value = false
    setTimeout(() => { showHint.value = false }, 2000)
  }
}

async function doDisconnect() {
  loading.value = true
  loadingText.value = '正在断开...'

  try {
    const result = await disconnectDevice(id.value)
    if (!result.ok && !result.mock) throw new Error(result.output || '断开失败')

    deviceStore.clearActiveDevice()
    showHint.value = true
    hintText.value = '已断开'
    terminalLines.value.push({ cmd: 'disconnect', out: result.output || 'ok' })
  } catch (e) {
    error.value = `断开失败: ${e.message}`
  } finally {
    loading.value = false
    setTimeout(() => { showHint.value = false }, 1500)
  }
}

function normalizeCoords(e) {
  const el = (connected.value && streamActive.value) ? videoEl.value : e.currentTarget
  if (!el) return { x: 0, y: 0 }
  const rect = el.getBoundingClientRect()
  return {
    x: ((e.clientX - rect.left) / rect.width) * (device?.info?.resolution?.split('x')[0] || 1080),
    y: ((e.clientY - rect.top) / rect.height) * (device?.info?.resolution?.split('x')[1] || 2400)
  }
}

function onScreenClick(e) {
  if (!connected.value) return
  const { x, y } = normalizeCoords(e)
  sendTouchEvent(id.value, x, y, 'down')
  showHint.value = true
  hintText.value = `触控 (${Math.round(x)}, ${Math.round(y)})`
  setTimeout(() => { showHint.value = false }, 1000)
}

function onTouchDown(e) {
  if (!connected.value) return
  pointerDown.value = true
  const { x, y } = normalizeCoords(e)
  sendTouchEvent(id.value, x, y, 'down', 1)
}

function onTouchMove(e) {
  if (!pointerDown.value || !connected.value) return
  const { x, y } = normalizeCoords(e)
  sendTouchEvent(id.value, x, y, 'move', 1)
}

function onTouchUp(e) {
  if (!pointerDown.value || !connected.value) return
  pointerDown.value = false
  const { x, y } = normalizeCoords(e)
  sendTouchEvent(id.value, x, y, 'up', 1)
}

async function sendKey(key) {
  if (!connected.value) return
  try {
    const result = await sendKeyEvent(id.value, key)
    terminalLines.value.push({ cmd: `key ${key}`, out: result.output || 'ok' })
  } catch (e) {
    error.value = `按键失败: ${e.message}`
  }
}

function toggleFs() {
  fullscreen.value = !fullscreen.value
}

async function takeScreenshot() {
  if (!connected.value) return
  try {
    const result = await sendAdbCommand(id.value, 'adb shell screencap -p /sdcard/screen.png && adb pull /sdcard/screen.png')
    terminalLines.value.push({ cmd: 'screencap', out: result.output || 'screenshot captured' })
    showHint.value = true
    hintText.value = '已截图'
    setTimeout(() => { showHint.value = false }, 1500)
  } catch (e) {
    error.value = `截图失败: ${e.message}`
  }
}

async function sendCommand() {
  if (!command.value.trim() || !id.value || sendingCmd.value) return
  sendingCmd.value = true
  try {
    const result = await sendAdbCommand(id.value, command.value)
    terminalLines.value.push({ cmd: command.value, out: result.output || JSON.stringify(result) })
  } catch (e) {
    terminalLines.value.push({ cmd: command.value, out: `error: ${e.message}` })
  } finally {
    sendingCmd.value = false
    if (terminalLines.value.length > 50) terminalLines.value = terminalLines.value.slice(-30)
  }
}

function pushSettings() {
  if (connected.value) {
    updateSessionSettings(id.value, {
      bitrate: settings.bitrate,
      fps: settings.fps,
      resolution: settings.resolution,
      bwe: settings.bwe,
      audio: settings.audio
    })
  }
}

function mockAction(name) {
  showHint.value = true
  hintText.value = `${name}（mock）`
  setTimeout(() => { showHint.value = false }, 1500)
}
</script>

<style scoped>
.client-page { display: flex; flex-direction: column; height: 100%; }
.client-toolbar {
  display: flex;
  align-items: center;
  gap: 16px;
  padding: 10px 16px;
  border-bottom: 1px solid var(--border);
  background: var(--bg-secondary);
}
.client-title { display: flex; align-items: center; gap: 8px; font-size: 14px; font-weight: 500; }
.client-toolbar-right { margin-left: auto; display: flex; align-items: center; gap: 6px; }
.dot-live { width: 8px; height: 8px; border-radius: 50%; background: var(--text-muted); }
.dot-live.connected { background: var(--success); box-shadow: 0 0 6px var(--success); }

.client-body {
  flex: 1;
  display: grid;
  grid-template-columns: 1fr 320px;
  min-height: 0;
}
.client-body.fullscreen { grid-template-columns: 1fr; }
.client-body.fullscreen .client-control { display: none; }
.client-stage {
  display: flex;
  align-items: center;
  justify-content: center;
  background: radial-gradient(ellipse at center, #14171f, #0a0c11);
  position: relative;
  padding: 20px;
  overflow: hidden;
}

/* WebRTC video element */
.webrtc-video {
  max-width: 100%;
  max-height: 100%;
  border-radius: 12px;
  box-shadow: 0 10px 40px rgba(0,0,0,0.5);
  object-fit: contain;
}
.frame-stream {
  cursor: pointer;
}

.phone-stage { perspective: 1200px; }
.phone-shell {
  width: min(320px, 70vh);
  aspect-ratio: 9 / 19.5;
  border-radius: 32px;
  background: linear-gradient(180deg, #1a1d26, #0e1015);
  border: 2px solid #2a3142;
  box-shadow: 0 30px 60px rgba(0,0,0,.5), inset 0 0 0 1px rgba(255,255,255,.04);
  position: relative;
  overflow: hidden;
  transform: rotateY(-8deg) rotateX(2deg);
  transition: transform 0.4s;
}
.phone-shell:hover { transform: rotateY(0deg) rotateX(0deg); }
.phone-notch {
  position: absolute;
  top: 8px;
  left: 50%;
  transform: translateX(-50%);
  width: 80px;
  height: 16px;
  background: #000;
  border-radius: 12px;
  z-index: 3;
}
.phone-screen {
  position: absolute;
  inset: 6px;
  border-radius: 26px;
  background: linear-gradient(180deg, #0d111a, #161a25);
  overflow: hidden;
  cursor: pointer;
  user-select: none;
}
.screen-grid {
  position: absolute;
  inset: 0;
  background-image:
    linear-gradient(rgba(255,255,255,.025) 1px, transparent 1px),
    linear-gradient(90deg, rgba(255,255,255,.025) 1px, transparent 1px);
  background-size: 20px 20px;
}
.status-bar {
  position: absolute;
  top: 8px;
  left: 16px;
  right: 16px;
  display: flex;
  justify-content: space-between;
  font-size: 10px;
  color: var(--text-muted);
  z-index: 2;
}
.screen-content {
  position: absolute;
  inset: 42px 0 30px;
  padding: 12px;
  display: flex;
  flex-direction: column;
  gap: 16px;
}
.app-row { display: grid; grid-template-columns: repeat(4, 1fr); gap: 14px 10px; }
.app-tile { display: flex; flex-direction: column; align-items: center; gap: 4px; }
.app-ico { width: 32px; height: 32px; border-radius: 8px; box-shadow: 0 2px 6px rgba(0,0,0,.3); }
.app-tile.small .app-ico { width: 24px; height: 24px; }
.app-name { font-size: 8px; color: var(--text-muted); }
.dock {
  margin-top: auto;
  display: flex;
  gap: 10px;
  justify-content: space-around;
  padding: 8px;
  background: rgba(255,255,255,0.04);
  border-radius: 14px;
}
.screen-hint {
  position: absolute;
  top: 50%;
  left: 50%;
  transform: translate(-50%,-50%);
  background: rgba(233, 69, 96, 0.9);
  color: white;
  padding: 6px 12px;
  border-radius: 6px;
  font-size: 11px;
  z-index: 5;
  animation: fadeOut 2s forwards;
}
@keyframes fadeOut { 0%, 70% { opacity: 1; } 100% { opacity: 0; } }
:deep(.touch-ripple) {
  position: absolute;
  width: 40px;
  height: 40px;
  margin: -20px;
  border-radius: 50%;
  background: rgba(255,255,255,0.4);
  animation: ripple 0.6s ease-out;
  pointer-events: none;
}
@keyframes ripple { to { transform: scale(2.5); opacity: 0; } }

/* Loading overlay */
.loading-overlay {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 12px;
  background: rgba(10, 12, 17, 0.8);
  z-index: 10;
  color: var(--text-secondary);
  font-size: 13px;
}
.spinner {
  width: 32px;
  height: 32px;
  border: 3px solid rgba(255,255,255,0.1);
  border-top-color: var(--accent);
  border-radius: 50%;
  animation: spin 0.7s linear infinite;
}
@keyframes spin { to { transform: rotate(360deg); } }

/* Error toast */
.error-toast {
  position: absolute;
  top: 12px;
  left: 50%;
  transform: translateX(-50%);
  background: rgba(233, 69, 96, 0.9);
  color: white;
  padding: 8px 14px;
  border-radius: 6px;
  font-size: 12px;
  display: flex;
  align-items: center;
  gap: 10px;
  z-index: 10;
  animation: slideDown 0.2s forwards;
}
@keyframes slideDown { from { opacity: 0; transform: translateX(-50%) translateY(-10px); } to { opacity: 1; } }
.error-toast .btn-mini {
  background: rgba(255,255,255,0.15);
  border: none;
  color: white;
  padding: 2px 6px;
  border-radius: 3px;
  cursor: pointer;
}

.client-control {
  background: var(--bg-secondary);
  border-left: 1px solid var(--border);
  overflow-y: auto;
  padding: 16px;
}
.ctrl-section { margin-bottom: 20px; }
.ctrl-section-title {
  font-size: 11px;
  text-transform: uppercase;
  color: var(--text-muted);
  margin-bottom: 10px;
  letter-spacing: 0.05em;
  font-weight: 600;
}
.param-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
.param {
  background: rgba(255,255,255,0.04);
  border: 1px solid var(--border);
  border-radius: 6px;
  padding: 8px 10px;
}
.param-label { font-size: 10px; color: var(--text-muted); }
.param-val { font-size: 18px; font-weight: 600; color: var(--text-primary); margin-top: 2px; }
.param-val small { font-size: 10px; color: var(--text-muted); margin-left: 2px; font-weight: 400; }
.param-val.small { font-size: 12px; font-weight: 500; }
.row { display: flex; align-items: center; gap: 10px; padding: 6px 0; font-size: 12px; color: var(--text-secondary); }
.row > span:first-child { min-width: 70px; }
.row input[type=range] { flex: 1; }
.row .num-val { min-width: 36px; text-align: right; color: var(--text-primary); font-size: 11px; }
.select {
  flex: 1;
  height: 28px;
  padding: 0 8px;
  background: rgba(0,0,0,0.25);
  border: 1px solid var(--border);
  border-radius: 4px;
  color: var(--text-primary);
  font-size: 12px;
}
.toggle {
  width: 36px;
  height: 20px;
  background: rgba(255,255,255,0.12);
  border-radius: 10px;
  position: relative;
  cursor: pointer;
  transition: background 0.15s;
  flex-shrink: 0;
}
.toggle::after {
  content: "";
  position: absolute;
  top: 2px;
  left: 2px;
  width: 16px;
  height: 16px;
  background: white;
  border-radius: 50%;
  transition: all 0.15s;
}
.toggle.on { background: var(--accent-blue); }
.toggle.on::after { left: 18px; }
.keymap-grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 6px; }
.keycap {
  height: 32px;
  background: rgba(255,255,255,0.05);
  border: 1px solid var(--border);
  border-radius: 5px;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 11px;
  color: var(--text-secondary);
  cursor: pointer;
  transition: all 0.1s;
}
.keycap:hover:not(:disabled) { background: rgba(233, 69, 96, 0.15); color: var(--accent); border-color: var(--accent); }
.keycap:disabled { opacity: 0.4; cursor: not-allowed; }
.term-output {
  background: #0a0c11;
  border: 1px solid var(--border);
  border-radius: 6px;
  padding: 10px;
  font-family: 'JetBrains Mono', 'Consolas', monospace;
  font-size: 11px;
  line-height: 1.6;
  color: #cbd5e1;
  max-height: 180px;
  overflow-y: auto;
}
.term-output .prompt { color: var(--success); }
.term-output .cmd { color: var(--text-primary); }
.term-output .out { color: var(--text-muted); padding-left: 10px; }
.command-row {
  display: flex;
  gap: 8px;
  margin-top: 8px;
}
.command-row input { flex: 1; min-width: 0; }
.cursor {
  display: inline-block;
  width: 7px;
  height: 12px;
  background: var(--success);
  vertical-align: -1px;
  animation: blink 1s steps(1) infinite;
}
@keyframes blink { 50% { opacity: 0; } }
</style>
