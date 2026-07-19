<template>
  <div class="page-pad">
    <div class="page-header">
      <h2 class="page-title">高级功能</h2>
      <p class="page-sub">通过 ScrcpyOverWebRTC 链路下发传感器、定位、ADB 和安装任务</p>
    </div>

    <div class="adv-grid">
      <div class="adv-card">
        <h3>传感器模拟</h3>
        <p>向设备注入加速度、陀螺仪、磁力计读数。</p>
        <div class="sensor-row">
          <div class="sensor">
            <span>加速度 X</span>
            <input v-model.number="sensor.ax" type="number" step="0.1" />
          </div>
          <div class="sensor">
            <span>加速度 Y</span>
            <input v-model.number="sensor.ay" type="number" step="0.1" />
          </div>
          <div class="sensor">
            <span>加速度 Z</span>
            <input v-model.number="sensor.az" type="number" step="0.1" />
          </div>
        </div>
        <button class="btn btn-secondary" @click="injectSensor" :disabled="commandLoading">注入到设备</button>
      </div>

      <div class="adv-card">
        <h3>GPS 定位</h3>
        <p>向设备注入经纬度坐标，适合定位相关业务测试。</p>
        <div class="sensor-row two">
          <div class="sensor">
            <span>经度</span>
            <input v-model.number="gps.lng" type="number" step="0.0001" />
          </div>
          <div class="sensor">
            <span>纬度</span>
            <input v-model.number="gps.lat" type="number" step="0.0001" />
          </div>
        </div>
        <button class="btn btn-secondary" @click="injectGps" :disabled="commandLoading">注入位置</button>
      </div>

      <div class="adv-card">
        <h3>批量 ADB 命令</h3>
        <p>对所有在线设备执行命令。真实版本应由后端按设备连接状态排队执行。</p>
        <textarea v-model="batchCmd" class="batch-input" placeholder="adb shell input keyevent KEYCODE_HOME" rows="3"></textarea>
        <div class="batch-actions">
          <span class="badge-blue badge">目标：{{ deviceStore.onlineCount }} 台</span>
          <button class="btn" @click="runBatch" :disabled="commandLoading">{{ commandLoading ? '执行中...' : '执行' }}</button>
        </div>
      </div>

      <div class="adv-card wide">
        <h3>脚本控制手机</h3>
        <p>编写多行 ADB shell 脚本，一次下发到选中的 Tailscale 在线设备。</p>
        <div class="script-presets">
          <button class="btn-mini" @click="script = presets.home">回到桌面</button>
          <button class="btn-mini" @click="script = presets.openSettings">打开设置</button>
          <button class="btn-mini" @click="script = presets.tapSwipe">点击滑动</button>
        </div>
        <textarea v-model="script" class="batch-input script-input" rows="7" spellcheck="false"></textarea>
        <div class="batch-actions">
          <span class="badge-blue badge">目标：{{ deviceStore.onlineDevices.map(d => d.id).join(', ') || '无' }}</span>
          <button class="btn" @click="runScript">运行脚本</button>
        </div>
        <pre v-if="scriptOutput" class="script-output">{{ scriptOutput }}</pre>
      </div>

      <div class="adv-card wide">
        <h3>APK 批量安装</h3>
        <p>上传 APK 后分发到全部在线设备。支持多文件并行上传。</p>
        <div class="upload-area" @click="triggerUpload" @dragover.prevent @drop.prevent="onDrop" :class="{ uploading }">
          <div class="upload-ico">{{ uploading ? '⏳' : 'APK' }}</div>
          <div>{{ uploading ? '上传中...' : '点击选择或拖拽 APK 到此处' }}</div>
          <small v-if="uploadStatus">{{ uploadStatus }}</small>
          <small v-else>支持 .apk 文件，多文件并行</small>
        </div>
        <input ref="fileInput" type="file" accept=".apk" multiple style="display:none" @change="onFilePick" />
      </div>

      <!-- Command / batch output -->
      <div v-if="commandOutput" class="adv-card wide">
        <h3>执行输出</h3>
        <pre class="script-output">{{ commandOutput }}</pre>
      </div>
    </div>
  </div>
</template>

<script setup>
import { ref } from 'vue'
import { useDeviceStore } from '@/stores/devices'
import { runDeviceScript, sendAdbCommand, uploadApk } from '@/services/control'

const deviceStore = useDeviceStore()
const sensor = ref({ ax: 0, ay: 0, az: 9.8 })
const gps = ref({ lng: 116.404, lat: 39.915 })
const batchCmd = ref('')
const script = ref('adb shell input keyevent KEYCODE_HOME')
const scriptOutput = ref('')
const fileInput = ref(null)
const uploading = ref(false)
const uploadStatus = ref('')
const commandOutput = ref('')
const commandLoading = ref('')

const presets = {
  home: 'adb shell input keyevent KEYCODE_HOME',
  openSettings: 'adb shell am start -a android.settings.SETTINGS',
  tapSwipe: 'adb shell input tap 540 1200\nadb shell input swipe 540 1800 540 600 300'
}

async function injectSensor() {
  const deviceIds = deviceStore.onlineDevices.map(d => d.id)
  if (!deviceIds.length) { alert('没有在线设备'); return }
  const cmd = `adb shell dumpsys sensorservice set ${sensor.value.ax} ${sensor.value.ay} ${sensor.value.az}`
  commandOutput.value = ''
  commandLoading.value = 'injecting sensor'
  const result = await runDeviceScript(deviceIds, cmd)
  commandOutput.value = result.output
  commandLoading.value = ''
}

async function injectGps() {
  const deviceIds = deviceStore.onlineDevices.map(d => d.id)
  if (!deviceIds.length) { alert('没有在线设备'); return }
  const cmd = `adb shell am broadcast -a android.intent.action.LOCATION_MOCK -e longitude ${gps.value.lng} -e latitude ${gps.value.lat}`
  commandOutput.value = ''
  commandLoading.value = 'injecting gps'
  const result = await runDeviceScript(deviceIds, cmd)
  commandOutput.value = result.output
  commandLoading.value = ''
}

async function runBatch() {
  if (!batchCmd.value.trim()) return
  const deviceIds = deviceStore.onlineDevices.map(d => d.id)
  if (!deviceIds.length) { alert('没有在线设备'); return }
  commandOutput.value = ''
  commandLoading.value = 'running batch'
  const result = await runDeviceScript(deviceIds, batchCmd.value)
  commandOutput.value = result.output
  commandLoading.value = ''
}

async function runScript() {
  if (!script.value.trim()) return
  const ids = deviceStore.onlineDevices.map(d => d.id)
  if (!ids.length) { scriptOutput.value = '错误：没有在线设备'; return }
  scriptOutput.value = '执行中...'
  const result = await runDeviceScript(ids, script.value)
  scriptOutput.value = result.output || JSON.stringify(result, null, 2)
}

function triggerUpload() {
  fileInput.value?.click()
}

async function onFilePick(e) {
  const files = Array.from(e.target.files)
  if (!files.length) return

  const deviceIds = deviceStore.onlineDevices.map(d => d.id)
  if (!deviceIds.length) { alert('没有在线设备'); return }

  uploading.value = true
  uploadStatus.value = ''

  let allOutput = []
  for (const file of files) {
    uploadStatus.value = `上传中: ${file.name} (${(file.size / 1024).toFixed(0)}KB)`
    for (const deviceId of deviceIds) {
      try {
        const result = await uploadApk(deviceId, file)
        allOutput.push(`[${deviceId}] ${file.name}: ${result.output || 'ok'}`)
      } catch (err) {
        allOutput.push(`[${deviceId}] ${file.name}: error - ${err.message}`)
      }
    }
  }
  uploadStatus.value = '上传完成'
  commandOutput.value = allOutput.join('\n')

  setTimeout(() => { uploadStatus.value = '' }, 3000)
  uploading.value = false
}

function onDrop(e) {
  const files = Array.from(e.dataTransfer.files)
  if (!files.length) return
  // Reuse the same upload logic
  const dt = new DataTransfer()
  files.forEach(f => dt.items.add(f))
  fileInput.value.files = dt.files
  onFilePick({ target: { files: dt.files } })
}
</script>

<style scoped>
.page-header { margin-bottom: 20px; }
.page-title { font-size: 20px; font-weight: 600; }
.page-sub { font-size: 13px; color: var(--text-secondary); margin-top: 2px; }
.adv-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 16px; }
.adv-card {
  background: var(--bg-secondary);
  border: 1px solid var(--border);
  border-radius: 10px;
  padding: 20px;
}
.adv-card.wide { grid-column: 1 / -1; }
.adv-card h3 { font-size: 15px; margin-bottom: 4px; }
.adv-card p { font-size: 12px; color: var(--text-secondary); margin-bottom: 14px; }
.sensor-row { display: grid; grid-template-columns: 1fr 1fr 1fr; gap: 8px; margin-bottom: 12px; }
.sensor-row.two { grid-template-columns: 1fr 1fr; }
.sensor { display: flex; flex-direction: column; gap: 4px; }
.sensor span { font-size: 11px; color: var(--text-muted); }
.sensor input { width: 100%; }
.batch-input {
  width: 100%;
  background: #0a0c11;
  border: 1px solid var(--border);
  border-radius: 6px;
  padding: 10px;
  color: var(--text-primary);
  font-family: 'JetBrains Mono', monospace;
  font-size: 12px;
  resize: vertical;
  margin-bottom: 8px;
}
.batch-actions { display: flex; justify-content: space-between; align-items: center; }
.script-presets { display: flex; gap: 8px; margin-bottom: 8px; }
.script-input { min-height: 150px; }
.script-output {
  margin-top: 10px;
  background: #0a0c11;
  border: 1px solid var(--border);
  border-radius: 6px;
  padding: 10px;
  color: #cbd5e1;
  font-size: 12px;
  white-space: pre-wrap;
}
.upload-area {
  border: 2px dashed var(--border);
  border-radius: 8px;
  padding: 30px 20px;
  text-align: center;
  color: var(--text-muted);
  cursor: pointer;
  transition: all 0.15s;
}
.upload-area:hover { border-color: var(--accent-blue); background: rgba(88,166,255,0.04); }
.upload-area.uploading { opacity: 0.6; cursor: wait; border-color: var(--accent); }
.upload-ico { font-size: 24px; margin-bottom: 8px; color: var(--accent-blue); font-weight: 700; }
.upload-area small { display: block; margin-top: 4px; font-size: 11px; }
</style>
