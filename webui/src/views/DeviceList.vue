<template>
  <div class="device-wall-page page-pad">
    <div class="page-header">
      <div class="page-header-left">
        <div>
          <h2 class="page-title">设备画面</h2>
          <p class="page-description">同时查看和控制所有在线手机</p>
        </div>
        <span class="device-count">{{ deviceStore.onlineCount }} 在线 / {{ deviceStore.devices.length }} 台</span>
      </div>

      <div class="page-tools">
        <div class="search-box">
          <span class="search-label">搜索</span>
          <input v-model="searchQuery" type="search" placeholder="设备 ID 或型号" />
        </div>
        <button class="btn btn-secondary" :disabled="deviceStore.loading" @click="refreshDevices">
          {{ deviceStore.loading ? '刷新中…' : '刷新设备' }}
        </button>
      </div>
    </div>

    <section class="stream-tuning" aria-label="画面调节">
      <label class="tuning-row">
        <span>小屏尺寸</span>
        <input v-model.number="smallScreenSize" type="range" min="160" max="300" step="10" />
        <output>{{ smallScreenSize }}px</output>
      </label>
      <label class="tuning-row">
        <span>小屏画质</span>
        <input v-model.number="streamQuality" type="range" min="35" max="95" step="5" />
        <output>{{ streamQuality }}% · {{ streamQuality >= 80 ? '720p' : streamQuality >= 55 ? '540p' : '360p' }}</output>
      </label>
      <label class="tuning-row">
        <span>小屏帧率</span>
        <input v-model.number="streamFps" type="range" min="5" max="30" step="1" />
        <output>{{ streamFps }}fps</output>
      </label>
    </section>

    <div v-if="filteredDevices.length === 0" class="empty-state">
      <div class="empty-mark" aria-hidden="true">—</div>
      <h3>暂无在线设备</h3>
      <p>设备上线后，手机屏幕会直接显示在这里。</p>
      <button class="btn" @click="$router.push('/deploy')">前往部署</button>
    </div>

    <div v-else class="device-wall">
      <article
        v-for="(d, index) in filteredDevices"
        :key="d.id"
        class="device-tile"
        :class="{ 'is-primary': d.id === primaryDeviceId }"
        :style="{ width: `${smallScreenSize}px`, flex: `0 0 ${smallScreenSize}px` }"
        @click="primaryDeviceId = d.id"
      >
        <header class="device-tile-head" title="点击选中设备" @click="primaryDeviceId = d.id">
          <div class="device-order">{{ String(index + 1).padStart(2, '0') }}</div>
          <div class="device-identity">
            <strong>{{ d.info?.model || 'Android Device' }}</strong>
            <span :title="d.id">{{ d.id }}</span>
          </div>
          <span class="stream-status" :class="{ live: hasLiveFrame(d.id), offline: d.status !== 'online' }">
            <span class="status-dot"></span>
            {{ hasLiveFrame(d.id) ? '实时' : d.status === 'online' ? '等待画面' : '未连接' }}
          </span>
          <button class="device-remove" type="button" title="移除设备" @click.stop="removeDevice(d)">×</button>
        </header>

        <div
          class="device-screen"
          :class="{ 'has-frame': hasLiveFrame(d.id) }"
          :style="screenStyle(d)"
          @pointerdown="onPointerDown(d, $event)"
          @pointermove="onPointerMove(d, $event)"
          @pointerup="onPointerUp(d, $event)"
          @pointercancel="cancelPointer"
        >
          <canvas
            v-show="h264Active[d.id]"
            :ref="element => setCanvasRef(d.id, element)"
            class="live-frame"
          ></canvas>
          <img
            v-if="!h264Active[d.id] && deviceFrames[d.id]"
            :src="deviceFrames[d.id]"
            :alt="`${d.info?.model || d.id} 实时屏幕`"
            class="live-frame"
            draggable="false"
          />
          <div v-if="!hasLiveFrame(d.id)" class="screen-placeholder">
            <div class="placeholder-device">{{ d.info?.model || d.id }}</div>
            <div class="placeholder-state">{{ d.status === 'online' ? '正在等待 Agent 推送画面' : '设备当前未连接' }}</div>
            <div class="placeholder-hint">连接成功后可直接点击屏幕控制</div>
          </div>

          <div class="live-ripple"></div>
        </div>

        <div class="screen-actions" @click.stop>
          <button type="button" :class="{ active: activeKey === `${d.id}:Home` }" @click="sendKey(d.id, 'Home')">
            {{ activeKey === `${d.id}:Home` ? '已主页' : '主页' }}
          </button>
          <button type="button" :class="{ active: activeKey === `${d.id}:Back` }" @click="sendKey(d.id, 'Back')">
            {{ activeKey === `${d.id}:Back` ? '已返回' : '返回' }}
          </button>
        </div>

      </article>
    </div>
  </div>
</template>

<script setup>
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { useDeviceStore } from '@/stores/devices'
import { sendKeyEvent } from '@/services/control'
import { unregisterDevice } from '@/services/devices'
import { connectSignaling, requestDeviceStream, sendDeviceKey, sendDeviceTouch, setDirectH264, setSignalingCallbacks, updateStreamSettings } from '@/services/signaling'

const deviceStore = useDeviceStore()

const searchQuery = ref('')
const deviceFrames = ref({})
const h264Active = ref({})
const deviceRatios = ref({})
const primaryDeviceId = ref('')
const activeKey = ref('')
const pointerState = ref(null)
const smallScreenSize = ref(loadSetting('device_wall_small_size', 210, 160, 300))
const streamQuality = ref(loadSetting('device_wall_quality_low_latency_v2', 45, 35, 95))
const streamFps = ref(loadSetting('device_wall_fps_low_latency', 30, 5, 30))
let streamSettingsTimer = null
const canvasRefs = new Map()
const videoDecoders = new Map()
const pendingVideoFrames = new Map()
const drawRequests = new Map()
const supportsWebCodecs = typeof VideoDecoder !== 'undefined' && typeof EncodedVideoChunk !== 'undefined'

function loadSetting(key, fallback, min, max) {
  const value = Number(localStorage.getItem(key))
  return value >= min && value <= max ? value : fallback
}

const filteredDevices = computed(() => {
  const query = searchQuery.value.trim().toLowerCase()
  return deviceStore.devices.filter(device => {
    if (!query) return true
    return [device.id, device.info?.model]
      .filter(Boolean)
      .join(' ')
      .toLowerCase()
      .includes(query)
  })
})

function subscribeToDevices() {
  deviceStore.onlineDevices.forEach(device => requestDeviceStream(device.id, supportsWebCodecs))
}

function hasLiveFrame(deviceId) {
  return Boolean(h264Active.value[deviceId] || deviceFrames.value[deviceId])
}

function setCanvasRef(deviceId, element) {
  if (element) canvasRefs.set(deviceId, element)
  else canvasRefs.delete(deviceId)
}

function closeDecoder(deviceId) {
  const entry = videoDecoders.get(deviceId)
  videoDecoders.delete(deviceId)
  try { entry?.decoder.close() } catch {}
  const frame = pendingVideoFrames.get(deviceId)
  pendingVideoFrames.delete(deviceId)
  try { frame?.close() } catch {}
  const requestId = drawRequests.get(deviceId)
  if (requestId) cancelAnimationFrame(requestId)
  drawRequests.delete(deviceId)
}

function fallBackToJpeg(deviceId, error) {
  console.warn(`[video] WebCodecs failed for ${deviceId}:`, error)
  closeDecoder(deviceId)
  h264Active.value = { ...h264Active.value, [deviceId]: false }
  setDirectH264(deviceId, false)
}

function drawLatestFrame(deviceId) {
  drawRequests.delete(deviceId)
  const frame = pendingVideoFrames.get(deviceId)
  if (!frame) return
  pendingVideoFrames.delete(deviceId)
  const canvas = canvasRefs.get(deviceId)
  if (!canvas) {
    frame.close()
    return
  }
  const width = frame.displayWidth || frame.codedWidth
  const height = frame.displayHeight || frame.codedHeight
  if (canvas.width !== width) canvas.width = width
  if (canvas.height !== height) canvas.height = height
  canvas.getContext('2d', { alpha: false })?.drawImage(frame, 0, 0, width, height)
  frame.close()
  h264Active.value = { ...h264Active.value, [deviceId]: true }
}

function getDecoder(deviceId, packet) {
  const current = videoDecoders.get(deviceId)
  if (current && current.width === packet.width && current.height === packet.height) return current.decoder
  closeDecoder(deviceId)
  const decoder = new VideoDecoder({
    output: frame => {
      const previous = pendingVideoFrames.get(deviceId)
      if (previous) previous.close()
      pendingVideoFrames.set(deviceId, frame)
      if (!drawRequests.has(deviceId)) {
        drawRequests.set(deviceId, requestAnimationFrame(() => drawLatestFrame(deviceId)))
      }
    },
    error: error => fallBackToJpeg(deviceId, error)
  })
  decoder.configure({
    codec: 'avc1.42E01E',
    codedWidth: packet.width,
    codedHeight: packet.height,
    optimizeForLatency: true,
    hardwareAcceleration: 'prefer-hardware'
  })
  videoDecoders.set(deviceId, { decoder, width: packet.width, height: packet.height })
  return decoder
}

function decodeH264Packet(packet, deviceId) {
  if (!deviceId || !supportsWebCodecs) return
  if (packet.width > 0 && packet.height > 0) {
    const ratio = `${packet.width} / ${packet.height}`
    if (deviceRatios.value[deviceId] !== ratio) deviceRatios.value = { ...deviceRatios.value, [deviceId]: ratio }
  }
  try {
    const decoder = getDecoder(deviceId, packet)
    // Keep the decoder queue shallow; dropping old delta frames is preferable to visible lag.
    if (decoder.decodeQueueSize > 2 && !packet.key) return
    decoder.decode(new EncodedVideoChunk({
      type: packet.key ? 'key' : 'delta',
      timestamp: Number(packet.timestamp),
      data: packet.data
    }))
  } catch (error) {
    fallBackToJpeg(deviceId, error)
  }
}

async function refreshDevices() {
  await deviceStore.loadDevices()
  subscribeToDevices()
}

async function sendKey(deviceId, key) {
  activeKey.value = `${deviceId}:${key}`
  try {
    if (!sendDeviceKey(deviceId, key)) await sendKeyEvent(deviceId, key)
  } finally {
    setTimeout(() => {
      if (activeKey.value === `${deviceId}:${key}`) activeKey.value = ''
    }, 700)
  }
}

function getDeviceResolution(device) {
  const [width, height] = String(device.info?.resolution || '1080x2248')
    .split('x')
    .map(Number)
  return {
    width: Number.isFinite(width) && width > 0 ? width : 1080,
    height: Number.isFinite(height) && height > 0 ? height : 2248
  }
}

function screenStyle(device) {
  if (deviceRatios.value[device.id]) return { aspectRatio: deviceRatios.value[device.id] }
  const { width, height } = getDeviceResolution(device)
  return { aspectRatio: `${width} / ${height}` }
}

async function removeDevice(device) {
  if (!window.confirm(`确定移除设备 ${device.id} 吗？`)) return
  try {
    await unregisterDevice(device.id)
    deviceStore.removeDevice(device.id)
    if (primaryDeviceId.value === device.id) primaryDeviceId.value = deviceStore.onlineDevices[0]?.id || ''
  } catch (error) {
    window.alert(`移除失败：${error.message}`)
  }
}

function getPointerPosition(device, event) {
  const rect = event.currentTarget.getBoundingClientRect()
  const resolution = getDeviceResolution(device)
  return {
    x: ((event.clientX - rect.left) / rect.width) * resolution.width,
    y: ((event.clientY - rect.top) / rect.height) * resolution.height,
    rect
  }
}

function onPointerDown(device, event) {
  if (!hasLiveFrame(device.id)) return
  event.preventDefault()
  event.currentTarget.setPointerCapture?.(event.pointerId)
  const point = getPointerPosition(device, event)
  pointerState.value = { deviceId: device.id, pointerId: event.pointerId, x: point.x, y: point.y, lastSentAt: Date.now() }
  sendDeviceTouch(device.id, point.x, point.y, 'down', event.pointerId)
}

function onPointerMove(device, event) {
  const state = pointerState.value
  if (!state || state.deviceId !== device.id || state.pointerId !== event.pointerId) return
  event.preventDefault()
  const now = Date.now()
  if (now - state.lastSentAt < 16) return
  const point = getPointerPosition(device, event)
  state.lastSentAt = now
  sendDeviceTouch(device.id, point.x, point.y, 'move', event.pointerId)
}

function onPointerUp(device, event) {
  const start = pointerState.value
  if (!start || start.deviceId !== device.id || start.pointerId !== event.pointerId) return
  event.preventDefault()
  const end = getPointerPosition(device, event)
  pointerState.value = null
  sendDeviceTouch(device.id, end.x, end.y, 'up', event.pointerId)
  if (Math.hypot(end.x - start.x, end.y - start.y) < 24) {
    showRipple(event.currentTarget, event.clientX - end.rect.left, event.clientY - end.rect.top)
  }
}

function cancelPointer() {
  const state = pointerState.value
  if (state) sendDeviceTouch(state.deviceId, state.x, state.y, 'cancel', state.pointerId)
  pointerState.value = null
}

function showRipple(target, x, y) {
  const ripple = target.querySelector('.live-ripple')
  if (ripple) {
    ripple.style.left = `${x}px`
    ripple.style.top = `${y}px`
    ripple.classList.remove('show')
    requestAnimationFrame(() => ripple.classList.add('show'))
    setTimeout(() => ripple.classList.remove('show'), 350)
  }
}

function applyStreamSettings() {
  updateStreamSettings(deviceStore.onlineDevices.map(device => device.id), {
    quality: streamQuality.value,
    fps: streamFps.value
  })
}

onMounted(() => {
  primaryDeviceId.value = ''
  setSignalingCallbacks({
    onOpen: subscribeToDevices,
    onFrame: (blobUrl, deviceId) => {
      if (!deviceId) return
      const previousUrl = deviceFrames.value[deviceId]
      if (previousUrl) URL.revokeObjectURL(previousUrl)
      deviceFrames.value = { ...deviceFrames.value, [deviceId]: blobUrl }
    },
    onH264Packet: decodeH264Packet
  })
  connectSignaling()
  subscribeToDevices()
  applyStreamSettings()
})

onUnmounted(() => {
  Object.values(deviceFrames.value).forEach(url => URL.revokeObjectURL(url))
  videoDecoders.forEach((_, deviceId) => closeDecoder(deviceId))
  setSignalingCallbacks({ onOpen: null, onFrame: null, onH264Packet: null })
  if (streamSettingsTimer) clearTimeout(streamSettingsTimer)
})

watch(() => deviceStore.onlineDevices.map(device => device.id).join(','), () => {
  subscribeToDevices()
  if (!deviceStore.devices.some(device => device.id === primaryDeviceId.value)) {
    primaryDeviceId.value = ''
  }
})

watch([smallScreenSize, streamQuality, streamFps], values => {
  localStorage.setItem('device_wall_small_size', String(values[0]))
  localStorage.setItem('device_wall_quality_low_latency', String(values[1]))
  localStorage.setItem('device_wall_fps_low_latency', String(values[2]))
  if (streamSettingsTimer) clearTimeout(streamSettingsTimer)
  streamSettingsTimer = setTimeout(applyStreamSettings, 350)
})
</script>

<style scoped>
.device-wall-page {
  height: 100%;
  min-width: 0;
  overflow: auto;
}

.page-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 20px;
  padding-bottom: 16px;
  margin-bottom: 18px;
  border-bottom: 1px solid var(--border);
}

.page-header-left,
.page-tools,
.search-box {
  display: flex;
  align-items: center;
}

.page-header-left { gap: 14px; min-width: 210px; }
.page-title { font-size: 20px; line-height: 1.25; font-weight: 650; }
.page-description { margin-top: 4px; color: var(--text-secondary); font-size: 12px; }
.device-count {
  flex-shrink: 0;
  padding: 5px 8px;
  border-radius: 5px;
  background: rgba(255,255,255,0.05);
  color: var(--text-secondary);
  font-size: 11px;
}

.page-tools { min-width: 0; justify-content: flex-end; gap: 10px; }

.search-box {
  width: 230px;
  height: 34px;
  padding-left: 10px;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: rgba(255,255,255,0.035);
}
.search-label { color: var(--text-muted); font-size: 11px; }
.search-box input {
  flex: 1;
  min-width: 0;
  border: 0;
  background: transparent;
}

.stream-tuning {
  display: grid;
  grid-template-columns: repeat(4, minmax(190px, 1fr));
  gap: 12px;
  margin-bottom: 18px;
  padding: 13px 15px;
  border: 1px solid var(--border);
  border-radius: 10px;
  background: var(--bg-secondary);
}
.tuning-row {
  display: grid;
  grid-template-columns: 64px minmax(70px, 1fr) 48px;
  align-items: center;
  gap: 9px;
  color: var(--text-secondary);
  font-size: 12px;
}
.tuning-row input { width: 100%; accent-color: var(--success); }
.tuning-row output { color: var(--text-primary); text-align: right; font-size: 11px; font-variant-numeric: tabular-nums; }

.device-wall {
  display: flex;
  flex-wrap: wrap;
  align-items: start;
  gap: 16px;
}

.device-tile {
  max-width: 100%;
  overflow: hidden;
  border: 0;
  border-radius: 12px;
  background: transparent;
  box-shadow: 0 12px 30px rgba(0,0,0,0.18);
  transition: border-color 0.18s, transform 0.18s;
}
.device-tile:hover { border-color: rgba(88,166,255,0.45); transform: translateY(-2px); }
.device-tile.is-primary { border-color: rgba(88,166,255,0.7); box-shadow: 0 12px 32px rgba(31,111,235,0.18); }

.device-tile-head {
  min-height: 0;
  height: 32px;
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto;
  align-items: center;
  gap: 6px;
  padding: 4px 7px;
  border: 1px solid var(--border);
  border-radius: 10px;
  margin-bottom: 8px;
  cursor: pointer;
}
.device-order {
  color: rgba(255,255,255,0.28);
  font-size: 16px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}
.device-identity { min-width: 0; }
.device-identity strong,
.device-identity span { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.device-identity strong { font-size: 11px; font-weight: 600; }
.device-identity span { margin-top: 1px; color: var(--text-muted); font-size: 9px; }
.stream-status { display: flex; align-items: center; gap: 4px; color: var(--warning); font-size: 10px; }
.stream-status.live { color: var(--success); }
.stream-status.offline { color: var(--danger); }
.status-dot { width: 6px; height: 6px; border-radius: 50%; background: currentColor; box-shadow: 0 0 6px currentColor; }
.device-remove { width: 20px; height: 20px; border-radius: 4px; color: var(--text-muted); font-size: 16px; line-height: 1; }
.device-remove:hover { color: var(--danger); background: rgba(248,81,73,0.14); }

.device-screen {
  position: relative;
  aspect-ratio: 9 / 18.5;
  overflow: hidden;
  display: flex;
  align-items: center;
  justify-content: center;
  background: #090b13;
  cursor: default;
  touch-action: none;
  overscroll-behavior: contain;
  border: 1px solid var(--border-strong);
  border-radius: 14px;
}
.device-screen.has-frame { cursor: crosshair; background: #000; }
.live-frame { width: 100%; height: 100%; object-fit: contain; display: block; user-select: none; }

.screen-placeholder {
  width: 100%;
  align-self: stretch;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: 20px;
  text-align: center;
  background:
    linear-gradient(rgba(88,166,255,0.035) 1px, transparent 1px),
    linear-gradient(90deg, rgba(88,166,255,0.035) 1px, transparent 1px),
    #0c101c;
  background-size: 24px 24px;
}
.placeholder-device { max-width: 100%; color: var(--text-primary); font-size: 16px; font-weight: 650; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.placeholder-state { margin-top: 10px; color: var(--warning); font-size: 12px; }
.placeholder-hint { max-width: 180px; margin-top: 6px; color: var(--text-muted); font-size: 10px; line-height: 1.5; }

.screen-actions {
  display: flex;
  gap: 6px;
  padding: 7px 10px;
  border: 1px solid var(--border);
  border-radius: 10px;
  margin-top: 8px;
  background: rgba(255,255,255,0.025);
}
.screen-actions button {
  flex: 1;
  min-width: 0;
  height: 28px;
  border-radius: 5px;
  background: rgba(255,255,255,0.07);
  color: var(--text-secondary);
  font-size: 10px;
}
.screen-actions button:hover,
.screen-actions button:focus-visible { background: rgba(255,255,255,0.14); color: var(--text-primary); outline: none; }
.screen-actions button.active { background: var(--success); color: #07130d; }
.screen-actions button.primary { background: var(--accent); color: white; }

.live-ripple {
  position: absolute;
  width: 52px;
  height: 52px;
  border: 2px solid rgba(255,255,255,0.75);
  border-radius: 50%;
  pointer-events: none;
  opacity: 0;
  transform: translate(-50%, -50%) scale(0.4);
}
.live-ripple.show { animation: touch-ripple 0.35s ease-out; }
@keyframes touch-ripple {
  0% { opacity: 0.8; transform: translate(-50%, -50%) scale(0.35); }
  100% { opacity: 0; transform: translate(-50%, -50%) scale(1); }
}

.empty-state { text-align: center; padding: 100px 20px; color: var(--text-secondary); }
.empty-state h3 { margin: 12px 0 6px; color: var(--text-primary); font-size: 18px; }
.empty-state p { margin-bottom: 20px; font-size: 13px; }
.empty-mark { width: 54px; height: 54px; margin: 0 auto; display: grid; place-items: center; border: 1px solid var(--border-strong); border-radius: 14px; color: var(--text-muted); font-size: 24px; }

@media (max-width: 1100px) {
  .page-header { align-items: flex-start; flex-direction: column; }
  .page-tools { width: 100%; justify-content: flex-start; flex-wrap: wrap; }
  .stream-tuning { grid-template-columns: repeat(2, minmax(190px, 1fr)); }
}

@media (max-width: 700px) {
  .device-wall-page { padding: 16px; }
  .page-header-left { align-items: flex-start; flex-direction: column; gap: 8px; }
  .search-box { width: 100%; }
  .page-tools .btn { width: 100%; }
  .stream-tuning { grid-template-columns: 1fr; }
  .device-wall { justify-content: center; }
}
</style>
