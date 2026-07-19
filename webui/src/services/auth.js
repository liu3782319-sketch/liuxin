export async function getAuthStatus() {
  const response = await fetch('/api/auth/status', { credentials: 'same-origin' })
  if (!response.ok) throw new Error(`认证状态检查失败：${response.status}`)
  return response.json()
}

export async function login(password) {
  const response = await fetch('/api/auth/login', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password })
  })
  const result = await response.json().catch(() => ({}))
  if (!response.ok) throw new Error(result.error || `登录失败：${response.status}`)
  return result
}

export async function logout() {
  await fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin' })
}
