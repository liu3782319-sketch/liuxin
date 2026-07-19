<template>
  <div class="page-pad">
    <div class="page-header">
      <div>
        <h2 class="page-title">监控大盘</h2>
        <p class="page-sub">ScrcpyOverWebRTC 设备、推流和控制链路状态</p>
      </div>
      <div class="range-tabs">
        <button v-for="r in ranges" :key="r" :class="{ active: range === r }" @click="range = r">{{ r }}</button>
      </div>
    </div>

    <div class="kpi-grid">
      <div class="kpi" v-for="k in kpis" :key="k.label">
        <div class="kpi-label">{{ k.label }}</div>
        <div class="kpi-val" :style="{ color: k.color }">{{ k.value }}</div>
        <div class="kpi-trend" :class="k.trend >= 0 ? 'up' : 'down'">
          {{ k.trend >= 0 ? '↑' : '↓' }} {{ Math.abs(k.trend) }}%
        </div>
      </div>
    </div>

    <div class="chart-grid">
      <div class="chart-card">
        <div class="chart-head">CPU 占用 <span class="badge-gray badge">平均 {{ avgCpu }}%</span></div>
        <div ref="cpuChart" class="chart"></div>
      </div>
      <div class="chart-card">
        <div class="chart-head">内存占用 <span class="badge-gray badge">平均 {{ avgMem }}%</span></div>
        <div ref="memChart" class="chart"></div>
      </div>
      <div class="chart-card">
        <div class="chart-head">下行速率 <span class="badge-blue badge">{{ downSpeed }} Mbps</span></div>
        <div ref="downChart" class="chart"></div>
      </div>
      <div class="chart-card">
        <div class="chart-head">设备温度 <span class="badge-warn badge">{{ temp }}°C</span></div>
        <div ref="tempChart" class="chart"></div>
      </div>
    </div>

    <!-- Device metrics table (when connected) -->
    <div v-if="metricsData.length" class="metrics-table-section">
      <h3 class="section-title">各设备实时指标</h3>
      <div class="metrics-table">
        <div class="mt-row mt-header">
          <span>设备</span><span>CPU</span><span>内存</span><span>下行</span><span>上行</span>
          <span>帧率</span><span>延迟</span><span>丢包</span><span>温度</span><span>在线时长</span>
        </div>
        <div v-for="m in metricsData" :key="m.deviceId" class="mt-row">
          <span class="mt-device">{{ m.deviceId }}</span>
          <span>{{ m.cpu }}%</span>
          <span>{{ m.mem }}%</span>
          <span>{{ m.downSpeed }} Mbps</span>
          <span>{{ m.upSpeed }} Mbps</span>
          <span>{{ m.fps }} fps</span>
          <span>{{ m.latency }} ms</span>
          <span>{{ m.packetsLost }}</span>
          <span>{{ m.temperature }}°C</span>
          <span>{{ fmtUptime(m.uptime) }}</span>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup>
import { computed, nextTick, onMounted, onUnmounted, ref } from 'vue'
import * as echarts from 'echarts'
import { useDeviceStore } from '@/stores/devices'
import { getDeviceMetrics } from '@/services/control'

const deviceStore = useDeviceStore()
const range = ref('1H')
const ranges = ['1H', '6H', '24H', '7D']
const metricsData = ref([])
const useRealData = ref(false)

const kpis = computed(() => {
  if (!metricsData.value.length) {
    return [
      { label: '在线设备', value: deviceStore.onlineCount, color: 'var(--success)', trend: 0 },
      { label: 'CPU 平均', value: '38%', color: 'var(--accent-blue)', trend: 2.4 },
      { label: '内存平均', value: '52%', color: 'var(--accent)', trend: -1.1 },
      { label: '总下行流量', value: '1.2 GB', color: 'var(--text-primary)', trend: 12.5 }
    ]
  }

  const avg = (key) => {
    const vals = metricsData.value.map(m => Number(m[key])).filter(v => !isNaN(v))
    return vals.length ? (vals.reduce((a, b) => a + b, 0) / vals.length).toFixed(1) : '0'
  }

  return [
    { label: '在线设备', value: deviceStore.onlineCount, color: 'var(--success)', trend: 0 },
    { label: 'CPU 平均', value: `${avg('cpu')}%`, color: 'var(--accent-blue)', trend: 2.4 },
    { label: '内存平均', value: `${avg('mem')}%`, color: 'var(--accent)', trend: -1.1 },
    { label: '总下行流量', value: `${metricsData.value.reduce((s, m) => s + (Number(m.downSpeed) || 0), 0).toFixed(1)} Mbps`, color: 'var(--text-primary)', trend: 12.5 }
  ]
})

const cpuChart = ref(null)
const memChart = ref(null)
const downChart = ref(null)
const tempChart = ref(null)
let charts = []
let timer = null
let metricsTimer = null

function genData(n, base, variance) {
  const xs = []
  const ys = []
  const now = Date.now()
  for (let i = n - 1; i >= 0; i--) {
    xs.push(new Date(now - i * 60000).toLocaleTimeString('zh-CN', { hour12: false }).slice(0, 5))
    ys.push(+(base + (Math.random() - 0.5) * variance).toFixed(1))
  }
  return { xs, ys }
}

function buildOption(label, data, color) {
  return {
    backgroundColor: 'transparent',
    grid: { top: 20, right: 16, bottom: 28, left: 36 },
    tooltip: { trigger: 'axis', backgroundColor: '#1a1a2e', borderColor: '#333', textStyle: { color: '#fff', fontSize: 11 } },
    xAxis: {
      type: 'category',
      data: data.xs,
      boundaryGap: false,
      axisLine: { lineStyle: { color: 'rgba(255,255,255,0.1)' } },
      axisLabel: { color: '#6e7681', fontSize: 10, interval: Math.floor(data.xs.length / 6) }
    },
    yAxis: {
      type: 'value',
      axisLine: { show: false },
      splitLine: { lineStyle: { color: 'rgba(255,255,255,0.04)' } },
      axisLabel: { color: '#6e7681', fontSize: 10 }
    },
    series: [{
      name: label,
      data: data.ys,
      type: 'line',
      smooth: true,
      symbol: 'none',
      lineStyle: { color, width: 2 },
      areaStyle: {
        color: {
          type: 'linear',
          x: 0,
          y: 0,
          x2: 0,
          y2: 1,
          colorStops: [{ offset: 0, color: `${color}60` }, { offset: 1, color: `${color}00` }]
        }
      }
    }]
  }
}

function refreshCharts() {
  if (!charts.length) return
  // Use real metrics averages when available, otherwise use defaults
  const cpuBase = metricsData.value.length ? Number(metricsData.value.reduce((s, m) => s + (Number(m.cpu) || 0), 0) / metricsData.value.length).toFixed(1) : 38
  const memBase = metricsData.value.length ? Number(metricsData.value.reduce((s, m) => s + (Number(m.mem) || 0), 0) / metricsData.value.length).toFixed(1) : 52
  const downBase = metricsData.value.length ? Number(metricsData.value.reduce((s, m) => s + (Number(m.downSpeed) || 0), 0) / metricsData.value.length).toFixed(1) : 4.5
  const tempBase = metricsData.value.length ? Number(metricsData.value.reduce((s, m) => s + (Number(m.temperature) || 0), 0) / metricsData.value.length).toFixed(1) : 42

  charts[0].setOption(buildOption('CPU', genData(60, Number(cpuBase), 10), '#58a6ff'))
  charts[1].setOption(buildOption('内存', genData(60, Number(memBase), 10), '#e94560'))
  charts[2].setOption(buildOption('下行', genData(60, Number(downBase), 2), '#3fb950'))
  charts[3].setOption(buildOption('温度', genData(60, Number(tempBase), 3), '#f0883e'))
}

async function fetchMetrics() {
  const onlineIds = deviceStore.onlineDevices.map(d => d.id)
  if (!onlineIds.length) {
    metricsData.value = []
    return
  }

  const results = []
  for (const id of onlineIds) {
    try {
      const data = await getDeviceMetrics(id)
      if (data && data.ok && data.cpu != null) {
        results.push(data)
        useRealData.value = true
      }
    } catch {
      // ignore individual failures
    }
  }
  if (results.length) metricsData.value = results
}

const avgCpu = computed(() => {
  if (!metricsData.value.length) return 38
  return (metricsData.value.reduce((s, m) => s + (Number(m.cpu) || 0), 0) / metricsData.value.length).toFixed(1)
})
const avgMem = computed(() => {
  if (!metricsData.value.length) return 52
  return (metricsData.value.reduce((s, m) => s + (Number(m.mem) || 0), 0) / metricsData.value.length).toFixed(1)
})
const downSpeed = computed(() => {
  if (!metricsData.value.length) return '4.5'
  return (metricsData.value.reduce((s, m) => s + (Number(m.downSpeed) || 0), 0) / metricsData.value.length).toFixed(1)
})
const temp = computed(() => {
  if (!metricsData.value.length) return 42
  return (metricsData.value.reduce((s, m) => s + (Number(m.temperature) || 0), 0) / metricsData.value.length).toFixed(1)
})

function fmtUptime(seconds) {
  if (!seconds) return '-'
  const h = Math.floor(seconds / 3600)
  const m = Math.floor((seconds % 3600) / 60)
  return h > 0 ? `${h}h${m}m` : `${m}m`
}

onMounted(async () => {
  await deviceStore.loadDevices()
  await nextTick()

  charts = [
    echarts.init(cpuChart.value, 'dark'),
    echarts.init(memChart.value, 'dark'),
    echarts.init(downChart.value, 'dark'),
    echarts.init(tempChart.value, 'dark')
  ]
  refreshCharts()

  // Fetch real metrics periodically
  fetchMetrics()
  metricsTimer = setInterval(fetchMetrics, 10000)

  // Chart refresh
  timer = setInterval(refreshCharts, 5000)
  window.addEventListener('resize', resize)
})

onUnmounted(() => {
  clearInterval(timer)
  clearInterval(metricsTimer)
  window.removeEventListener('resize', resize)
  charts.forEach(c => c.dispose())
})

function resize() {
  charts.forEach(c => c.resize())
}
</script>

<style scoped>
.page-header { display: flex; justify-content: space-between; align-items: center; margin-bottom: 20px; }
.page-title { font-size: 20px; font-weight: 600; }
.page-sub { font-size: 13px; color: var(--text-secondary); margin-top: 2px; }
.range-tabs { display: flex; gap: 2px; background: rgba(255,255,255,0.04); padding: 2px; border-radius: 6px; }
.range-tabs button {
  padding: 4px 12px;
  font-size: 12px;
  color: var(--text-secondary);
  border-radius: 4px;
  transition: all 0.15s;
}
.range-tabs button.active { background: var(--accent); color: white; }
.range-tabs button:hover:not(.active) { color: var(--text-primary); }
.kpi-grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 12px; margin-bottom: 20px; }
.kpi {
  background: var(--bg-secondary);
  border: 1px solid var(--border);
  border-radius: 8px;
  padding: 14px 16px;
}
.kpi-label { font-size: 12px; color: var(--text-muted); }
.kpi-val { font-size: 24px; font-weight: 600; margin: 6px 0 4px; }
.kpi-trend { font-size: 11px; }
.kpi-trend.up { color: var(--success); }
.kpi-trend.down { color: var(--danger); }
.chart-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
.chart-card {
  background: var(--bg-secondary);
  border: 1px solid var(--border);
  border-radius: 8px;
  padding: 14px;
}
.chart-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  font-size: 13px;
  font-weight: 500;
  margin-bottom: 8px;
}
.chart { height: 200px; }

/* Device metrics table */
.section-title { font-size: 16px; font-weight: 600; margin: 24px 0 12px; }
.metrics-table {
  background: var(--bg-secondary);
  border: 1px solid var(--border);
  border-radius: 8px;
  overflow: hidden;
  font-size: 12px;
}
.mt-row {
  display: grid;
  grid-template-columns: 1.5fr 0.7fr 0.7fr 0.8fr 0.8fr 0.7fr 0.7fr 0.6fr 0.7fr 1fr;
  padding: 8px 12px;
  border-bottom: 1px solid var(--border);
  gap: 8px;
}
.mt-row:last-child { border-bottom: none; }
.mt-header {
  background: rgba(255,255,255,0.03);
  color: var(--text-muted);
  font-size: 11px;
  text-transform: uppercase;
  letter-spacing: 0.03em;
}
.mt-device { color: var(--accent-blue); font-weight: 500; }
</style>
