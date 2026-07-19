const API_BASE = import.meta.env.VITE_API_BASE || ''

export async function fetchDevices() {
  if (!API_BASE) return null

  const res = await fetch(`${API_BASE}/devices`)
  if (!res.ok) throw new Error(`failed to fetch devices: ${res.status}`)
  const data = await res.json()
  return data.devices || []
}

export async function unregisterDevice(deviceId) {
  const res = await fetch(`${API_BASE}/devices/register`, {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: deviceId })
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data.error || `failed to remove device: ${res.status}`)
  return data
}
