const API_BASE = import.meta.env.VITE_API_BASE || ''

async function request(path, payload) {
  if (!API_BASE) {
    return {
      ok: true,
      mock: true,
      output: `mock executed: ${payload?.command || payload?.script || path}`
    }
  }

  const res = await fetch(`${API_BASE}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  })
  if (!res.ok) throw new Error(`request failed: ${res.status}`)
  return res.json()
}

function get(path) {
  if (!API_BASE) {
    return { ok: true, mock: true, output: `mock GET ${path}` }
  }
  return fetch(`${API_BASE}${path}`).then(r => r.json())
}

export function sendAdbCommand(deviceId, command) {
  return request(`/devices/${deviceId}/adb`, { command })
}

export function runDeviceScript(deviceIds, script) {
  return request('/devices/scripts', { deviceIds, script })
}

export function connectDevice(deviceId) {
  return request(`/devices/${deviceId}/connect`, {})
}

export function disconnectDevice(deviceId) {
  return request(`/devices/${deviceId}/disconnect`, {})
}

export function sendTouchEvent(deviceId, x, y, action, pointerId) {
  return request(`/devices/${deviceId}/input/touch`, { x, y, action, pointerId })
}

export function sendKeyEvent(deviceId, key) {
  return request(`/devices/${deviceId}/input/key`, { key })
}

export function getDeviceMetrics(deviceId) {
  return get(`/devices/${deviceId}/metrics`)
}

export function updateSessionSettings(deviceId, settings) {
  if (!API_BASE) {
    return { ok: true, mock: true, output: 'settings updated (mock)' }
  }
  return fetch(`${API_BASE}/devices/${deviceId}/session/settings`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ settings })
  }).then(r => r.json())
}

export async function uploadApk(deviceId, file) {
  if (!API_BASE) {
    return {
      ok: true,
      mock: true,
      output: `APK queued (mock): ${file.name} (${(file.size / 1024).toFixed(1)}KB)`
    }
  }

  const form = new FormData()
  form.append('apk', file)

  const res = await fetch(`${API_BASE}/devices/${deviceId}/apk`, {
    method: 'POST',
    body: form
  })
  if (!res.ok) throw new Error(`APK upload failed: ${res.status}`)
  return res.json()
}
