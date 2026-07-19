<template>
  <div v-if="authChecking" class="auth-loading">正在检查登录状态…</div>
  <Login v-else-if="!authenticated" @authenticated="handleAuthenticated" />
  <div v-else class="app-shell">
    <header class="topbar">
      <div class="brand">
        <div class="brand-logo">CP</div>
        <span>Cloud Phone</span>
        <span class="badge">Mock 控制台</span>
      </div>

      <div class="topbar-stats">
        <span class="status-pill" :class="connClass">
          <span class="dot"></span>
          {{ connText }}
        </span>
        <span class="stat">延迟 <b>{{ latency }}ms</b></span>
        <span class="stat">码率 <b>{{ bitrate }}Mbps</b></span>
        <span class="stat">帧率 <b>{{ fps }}fps</b></span>
      </div>

      <div class="topbar-right">
        <button class="btn-icon" title="刷新" @click="refresh">刷新</button>
        <button class="btn-icon" title="截图" @click="snap">截图</button>
        <button class="btn btn-secondary" @click="toggleConn">
          {{ connected ? '断开' : '连接' }}
        </button>
        <button class="avatar logout-button" title="退出登录" @click="handleLogout">云</button>
      </div>
    </header>

    <div class="main">
      <aside class="sidebar">
        <div class="sidebar-section">
          <div class="sidebar-title">导航</div>
          <div
            v-for="item in nav"
            :key="item.path"
            class="nav-item"
            :class="{ active: $route.path === item.path }"
            @click="$router.push(item.path)"
          >
            <span class="ico">{{ item.icon }}</span>
            <span>{{ item.label }}</span>
          </div>
        </div>

        <div class="sidebar-section">
          <div class="sidebar-title">
            <span>在线设备</span>
            <span class="badge-gray badge">{{ deviceStore.onlineCount }}</span>
          </div>
          <div
            v-for="d in deviceStore.onlineDevices"
            :key="d.id"
            class="device-mini"
          >
            <div class="device-mini-ico">📱</div>
            <div class="device-mini-info">
              <div class="device-mini-name">{{ d.info?.model || d.id }}</div>
              <div class="device-mini-meta">
                <span class="badge-green badge">{{ d.status === 'connected' ? '已连' : '在线' }}</span>
                <span class="text-mute">Android {{ d.info?.androidVersion || '-' }}</span>
              </div>
            </div>
          </div>
        </div>

        <div class="sidebar-foot">
          <div>IPv6: <b style="color: var(--success)">已启用</b></div>
          <div>TURN: <b style="color: var(--success)">ok</b></div>
        </div>
      </aside>

      <main class="content">
        <router-view />
      </main>
    </div>
  </div>
</template>

<script setup>
import { computed, onMounted, ref } from 'vue'
import { useDeviceStore } from '@/stores/devices'
import { useSettingsStore } from '@/stores/settings'
import { getAuthStatus, logout } from '@/services/auth'
import Login from '@/views/Login.vue'

const deviceStore = useDeviceStore()
const settings = useSettingsStore()
const authChecking = ref(true)
const authenticated = ref(false)

const nav = [
  { path: '/', label: '设备画面', icon: '📋' },
  { path: '/deploy', label: '设备部署', icon: '🚀' }
]

const connected = computed(() => deviceStore.activeDeviceId != null)
const connClass = computed(() => {
  if (!deviceStore.activeDeviceId) return 'off'
  return deviceStore.activeDeviceStatus === 'connected' ? '' : 'idle'
})
const connText = computed(() => {
  if (!deviceStore.activeDeviceId) return '空闲'
  if (deviceStore.activeDeviceStatus === 'connected') return 'WebRTC 已连接'
  if (deviceStore.activeDeviceStatus === 'connecting') return 'WebRTC 握手中'
  return 'WebRTC 异常'
})
const latency = computed(() => settings.latency)
const bitrate = computed(() => settings.bitrate)
const fps = computed(() => settings.fps)

function refresh() {
  deviceStore.refresh()
}

function snap() {
  alert('已截图（mock）')
}

function toggleConn() {
  if (connected.value) {
    deviceStore.clearActiveDevice()
  } else if (deviceStore.onlineDevices.length) {
    deviceStore.connect(deviceStore.onlineDevices[0].id)
  }
}

async function handleAuthenticated() {
  authenticated.value = true
  await deviceStore.loadDevices()
}

async function handleLogout() {
  await logout()
  window.location.reload()
}

onMounted(async () => {
  try {
    const status = await getAuthStatus()
    authenticated.value = Boolean(status.authenticated)
    if (authenticated.value) await deviceStore.loadDevices()
  } finally {
    authChecking.value = false
  }
})
</script>

<style scoped>
.topbar-stats {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-left: 16px;
  font-size: 12px;
  color: var(--text-secondary);
}
.topbar-stats .stat b { color: var(--text-primary); margin-left: 4px; font-weight: 600; }

.topbar-right {
  margin-left: auto;
  display: flex;
  align-items: center;
  gap: 8px;
}
.avatar {
  width: 30px;
  height: 30px;
  border-radius: 50%;
  background: linear-gradient(135deg, #e94560, #58a6ff);
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 12px;
  font-weight: 600;
  margin-left: 4px;
}
.logout-button { border: 0; cursor: pointer; }
.auth-loading {
  min-height: 100vh;
  display: grid;
  place-items: center;
  color: var(--text-secondary);
  background: var(--bg-primary);
}

.device-mini {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px;
  border-radius: 6px;
  cursor: pointer;
  transition: background 0.15s;
  margin-bottom: 2px;
}
.device-mini:hover { background: rgba(255,255,255,0.04); }
.device-mini.active { background: rgba(233, 69, 96, 0.12); }
.device-mini-ico {
  width: 30px;
  height: 30px;
  border-radius: 6px;
  background: rgba(255,255,255,0.06);
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 14px;
  flex-shrink: 0;
}
.device-mini-info { min-width: 0; flex: 1; }
.device-mini-name {
  font-size: 12px;
  color: var(--text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.device-mini-meta {
  display: flex;
  gap: 6px;
  align-items: center;
  font-size: 10px;
  margin-top: 2px;
}
.text-mute { color: var(--text-muted); }

.sidebar-foot {
  margin-top: auto;
  padding: 12px;
  border-top: 1px solid var(--border);
  font-size: 11px;
  color: var(--text-muted);
  display: flex;
  flex-direction: column;
  gap: 4px;
}
</style>
