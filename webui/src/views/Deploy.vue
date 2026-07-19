<template>
  <div class="page-pad">
    <div class="page-header">
      <h2 class="page-title">设备部署</h2>
      <p class="page-sub">注册 Android 设备到 ScrcpyOverWebRTC 控制台</p>
    </div>

    <div class="deploy-grid">
      <div class="deploy-card highlight">
        <div class="card-badge">推荐</div>
        <h3>方式一：Tailscale 远程部署</h3>
        <p>手机和控制端加入同一个 Tailnet 后，Agent 使用 Tailscale IP 或 MagicDNS 连接信令服务。这个路径适合异地手机、无线 ADB、redroid 和长期在线设备。</p>
        <div class="warn-box">请确认手机能访问信令地址，并且防火墙放行信令端口和 TURN 端口。</div>
        <button class="btn btn-block" @click="registerTailscaleDevice">注册 Tailscale 设备</button>
      </div>

      <div class="deploy-card">
        <h3>方式二：命令行部署</h3>
        <p>适用于 Linux、macOS、Windows、redroid 容器、远程虚拟机或已存在 ADB 连接的设备。Tailscale 网络下建议填入信令机的 Tailscale IP 或 MagicDNS 名称。</p>

        <div class="prereq">
          <div class="prereq-title">接入前准备</div>
          <ul>
            <li>手机端：开启开发者选项和 USB 调试，并连接 Tailscale。</li>
            <li>控制端：信令服务监听 Tailscale 可访问地址，例如 <code>100.x.y.z:8443</code>。</li>
          </ul>
        </div>

        <div class="form-grid">
          <div>
            <label>信令服务器</label>
            <input v-model="signaling" type="text" placeholder="192.168.1.100:8443" />
          </div>
          <div>
            <label>设备 ID</label>
            <input v-model="deviceId" type="text" placeholder="device_01" />
          </div>
        </div>

        <div class="config-block">
          <div class="cfg-row">
            <span>信令地址</span>
            <code>{{ protocol }}{{ signaling }}/register_agent</code>
            <button class="btn-mini" @click="copy(protocol + signaling + '/register_agent')">复制</button>
          </div>
          <div class="cfg-row">
            <span>TURN 服务</span>
            <code>turn:user:pwd@{{ ip }}:3478</code>
            <button class="btn-mini" @click="copy('turn:user:pwd@' + ip + ':3478')">复制</button>
          </div>
        </div>

        <div class="os-tabs">
          <button :class="{ active: os === 'unix' }" @click="os = 'unix'">Linux / macOS</button>
          <button :class="{ active: os === 'win' }" @click="os = 'win'">Windows CMD</button>
        </div>

        <div class="terminal">
          <pre v-if="os === 'unix'">chmod +x run.sh
./run.sh \
  -id "{{ deviceId || 'device_01' }}" \
  -signaling "{{ protocol }}{{ signaling }}" \
  -ice-servers "turn:user:pwd@{{ ip }}:3478"</pre>
          <pre v-else>run.bat ^
  -id "{{ deviceId || 'device_01' }}" ^
  -signaling "{{ protocol }}{{ signaling }}" ^
  -ice-servers "turn:user:pwd@{{ ip }}:3478"</pre>
          <button class="btn-mini copy-bottom" @click="copyCmd">复制命令</button>
        </div>
      </div>

      <div class="deploy-card">
        <h3>本机调试：WebUSB</h3>
        <p>只用于手机通过 USB 直接连接当前电脑的调试场景。你的 Tailscale 链路不依赖这个入口。</p>
        <button class="btn btn-secondary btn-block" @click="onWebUsb">添加本机 USB 演示设备</button>
      </div>
    </div>
  </div>
</template>

<script setup>
import { computed, ref } from 'vue'
import { useDeviceStore } from '@/stores/devices'

const deviceStore = useDeviceStore()
const signaling = ref('192.168.1.100:8443')
const deviceId = ref('device_01')
const os = ref('unix')

const protocol = computed(() => location.protocol === 'https:' ? 'wss://' : 'ws://')
const ip = computed(() => signaling.value.split(':')[0] || '127.0.0.1')

function registerTailscaleDevice() {
  deviceStore.addDevice({
    id: deviceId.value || `phone_${Date.now()}`,
    info: {
      model: 'Tailscale Android',
      androidVersion: '13',
      resolution: '1080x2400',
      serial: `TS-${Math.floor(Math.random() * 10000)}`
    }
  })
  alert('已注册 Tailscale 演示设备（mock）。真实版本需要 Agent 主动连接信令服务。')
}

function onWebUsb() {
  deviceStore.addDevice({
    id: `usb_${Date.now()}`,
    info: {
      model: 'USB Android',
      androidVersion: '13',
      resolution: '1080x2400',
      serial: `USB-${Math.floor(Math.random() * 10000)}`
    }
  })
  alert('已添加本机 USB 演示设备（mock）。')
}

async function copy(t) {
  await navigator.clipboard?.writeText(t)
  alert('已复制')
}

function copyCmd() {
  const cmd = os.value === 'unix'
    ? `./run.sh -id "${deviceId.value}" -signaling "${protocol.value}${signaling.value}" -ice-servers "turn:user:pwd@${ip.value}:3478"`
    : `run.bat -id "${deviceId.value}" -signaling "${protocol.value}${signaling.value}" -ice-servers "turn:user:pwd@${ip.value}:3478"`
  copy(cmd)
}
</script>

<style scoped>
.page-header { margin-bottom: 20px; }
.page-title { font-size: 20px; font-weight: 600; }
.page-sub { font-size: 13px; color: var(--text-secondary); margin-top: 2px; }
.deploy-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 16px; }
.deploy-card {
  background: var(--bg-secondary);
  border: 1px solid var(--border);
  border-radius: 10px;
  padding: 20px;
  position: relative;
}
.deploy-card.highlight { border-color: rgba(88,166,255,0.3); background: linear-gradient(180deg, rgba(88,166,255,0.04), transparent); }
.card-badge {
  position: absolute;
  top: 14px;
  right: 14px;
  background: var(--success);
  color: white;
  font-size: 10px;
  font-weight: 600;
  padding: 2px 8px;
  border-radius: 10px;
}
.deploy-card h3 { font-size: 16px; margin-bottom: 8px; }
.deploy-card p { font-size: 13px; color: var(--text-secondary); line-height: 1.6; margin-bottom: 16px; }
.warn-box {
  background: rgba(248, 81, 73, 0.08);
  border: 1px solid rgba(248, 81, 73, 0.2);
  color: var(--danger);
  padding: 8px 12px;
  border-radius: 6px;
  font-size: 12px;
  margin-bottom: 16px;
}
.btn-block { width: 100%; height: 36px; }
.prereq {
  background: rgba(255,255,255,0.02);
  border: 1px solid var(--border);
  border-radius: 6px;
  padding: 10px 12px;
  margin-bottom: 14px;
}
.prereq-title { font-size: 12px; font-weight: 600; color: var(--warning); margin-bottom: 4px; }
.prereq ul { font-size: 12px; color: var(--text-secondary); padding-left: 18px; line-height: 1.6; }
.form-grid { display: grid; grid-template-columns: 1.4fr 1fr; gap: 8px; margin-bottom: 12px; }
.form-grid label { font-size: 11px; color: var(--text-muted); display: block; margin-bottom: 4px; }
.form-grid input { width: 100%; }
.config-block {
  background: rgba(0,0,0,0.15);
  border: 1px solid var(--border);
  border-radius: 6px;
  padding: 10px 12px;
  margin-bottom: 12px;
}
.cfg-row { display: flex; align-items: center; gap: 8px; font-size: 12px; padding: 4px 0; }
.cfg-row span { color: var(--text-muted); flex-shrink: 0; }
.cfg-row code { color: var(--accent-blue); font-family: monospace; font-size: 11px; flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.btn-mini {
  background: rgba(255,255,255,0.06);
  border: 1px solid var(--border);
  color: var(--text-secondary);
  font-size: 11px;
  padding: 2px 6px;
  border-radius: 3px;
  cursor: pointer;
}
.btn-mini:hover { background: rgba(255,255,255,0.12); color: var(--text-primary); }
.os-tabs { display: flex; gap: 4px; margin-bottom: 8px; }
.os-tabs button {
  padding: 4px 10px;
  font-size: 12px;
  color: var(--text-secondary);
  background: rgba(255,255,255,0.04);
  border: 1px solid var(--border);
  border-radius: 4px;
  cursor: pointer;
}
.os-tabs button.active { background: rgba(88,166,255,0.15); color: var(--accent-blue); border-color: var(--accent-blue); }
.terminal {
  position: relative;
  background: #0a0c11;
  border: 1px solid var(--border);
  border-radius: 6px;
  padding: 12px 12px 36px;
  font-family: 'JetBrains Mono', monospace;
  font-size: 11px;
  color: #cbd5e1;
  line-height: 1.6;
}
.terminal pre { margin: 0; white-space: pre-wrap; word-break: break-all; }
.copy-bottom { position: absolute; right: 8px; bottom: 8px; }
</style>
