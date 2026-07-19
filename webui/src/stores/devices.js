import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import { fetchDevices } from '@/services/devices'

const MOCK_DEVICES = [
  { id: 'phone_03', info: { model: 'Xiaomi 13', androidVersion: '14', resolution: '1080x2400', serial: 'SN-XM03-2024' } },
  { id: 'phone_04', info: { model: 'Xiaomi 8', androidVersion: '10', resolution: '1080x2248', serial: 'SN-XM8-001' } },
  { id: 'phone_05', info: { model: 'Xiaomi 8', androidVersion: '10', resolution: '1080x2248', serial: 'SN-XM8-002' } },
  { id: 'phone_06', info: { model: 'Xiaomi 8', androidVersion: '9', resolution: '1080x2248', serial: 'SN-XM8-003' } }
]

export const useDeviceStore = defineStore('devices', () => {
  const devices = ref([])
  const activeDeviceId = ref(null)
  const activeDeviceStatus = ref('idle')
  const loading = ref(false)

  const onlineDevices = computed(() => devices.value.filter(d => d.status === 'online'))
  const offlineDevices = computed(() => devices.value.filter(d => d.status === 'offline'))
  const onlineCount = computed(() => onlineDevices.value.length)
  const activeDevice = computed(() => devices.value.find(d => d.id === activeDeviceId.value))

  function bootstrapMock() {
    if (devices.value.length) return
    devices.value = MOCK_DEVICES.map(device => ({
      ...device,
      status: 'online',
      lastSeen: new Date().toISOString()
    }))
  }

  async function loadDevices() {
    loading.value = true
    try {
      const remoteDevices = await fetchDevices()
      if (remoteDevices?.length) {
        devices.value = remoteDevices
      } else {
        bootstrapMock()
      }
    } catch {
      bootstrapMock()
    } finally {
      loading.value = false
    }
  }

  function refresh() {
    loading.value = true
    setTimeout(() => {
      loading.value = false
    }, 400)
  }

  function connect(id) {
    if (!devices.value.find(d => d.id === id)) return
    activeDeviceId.value = id
    activeDeviceStatus.value = 'connecting'
    setTimeout(() => {
      if (activeDeviceId.value === id) activeDeviceStatus.value = 'connected'
    }, 800)
  }

  function clearActiveDevice() {
    activeDeviceId.value = null
    activeDeviceStatus.value = 'idle'
  }

  function addDevice(device) {
    if (devices.value.find(d => d.id === device.id)) return
    devices.value.push({ ...device, status: 'online', lastSeen: new Date().toISOString() })
  }

  function removeDevice(id) {
    devices.value = devices.value.filter(d => d.id !== id)
    if (activeDeviceId.value === id) clearActiveDevice()
  }

  return {
    devices,
    activeDeviceId,
    activeDeviceStatus,
    loading,
    onlineDevices,
    offlineDevices,
    onlineCount,
    activeDevice,
    bootstrapMock,
    loadDevices,
    refresh,
    connect,
    clearActiveDevice,
    addDevice,
    removeDevice
  }
})
