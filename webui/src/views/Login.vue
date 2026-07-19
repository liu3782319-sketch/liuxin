<template>
  <main class="login-page">
    <form class="login-card" @submit.prevent="submit">
      <div class="login-logo">CP</div>
      <h1>Cloud Phone</h1>
      <p>登录后才能查看和控制 Tailscale 手机</p>

      <label for="password">访问密码</label>
      <input
        id="password"
        v-model="password"
        type="password"
        autocomplete="current-password"
        autofocus
        required
        placeholder="请输入访问密码"
      />
      <p v-if="error" class="login-error" role="alert">{{ error }}</p>
      <button class="btn" type="submit" :disabled="submitting">
        {{ submitting ? '正在登录…' : '登录' }}
      </button>
      <small>手机连接仅允许 Tailscale IP</small>
    </form>
  </main>
</template>

<script setup>
import { ref } from 'vue'
import { login } from '@/services/auth'

const emit = defineEmits(['authenticated'])
const password = ref('')
const error = ref('')
const submitting = ref(false)

async function submit() {
  error.value = ''
  submitting.value = true
  try {
    await login(password.value)
    emit('authenticated')
  } catch (loginError) {
    error.value = loginError.message === 'unauthorized' ? '密码错误' : loginError.message
  } finally {
    submitting.value = false
  }
}
</script>

<style scoped>
.login-page {
  min-height: 100vh;
  display: grid;
  place-items: center;
  padding: 24px;
  background: radial-gradient(circle at 50% 20%, rgba(88,166,255,0.12), transparent 34%), var(--bg-primary);
}
.login-card {
  width: min(100%, 380px);
  padding: 34px;
  border: 1px solid var(--border-strong);
  border-radius: 14px;
  background: var(--bg-secondary);
  box-shadow: 0 24px 70px rgba(0,0,0,0.35);
}
.login-logo {
  width: 46px;
  height: 46px;
  display: grid;
  place-items: center;
  border-radius: 11px;
  background: linear-gradient(135deg, #e94560, #58a6ff);
  color: white;
  font-weight: 700;
}
h1 { margin-top: 18px; font-size: 24px; }
.login-card > p { margin: 7px 0 24px; color: var(--text-secondary); font-size: 13px; }
label { display: block; margin-bottom: 7px; color: var(--text-secondary); font-size: 12px; }
input {
  width: 100%;
  height: 42px;
  padding: 0 12px;
  border: 1px solid var(--border-strong);
  border-radius: 7px;
  background: var(--bg-primary);
  color: var(--text-primary);
}
input:focus { border-color: var(--accent); outline: none; }
.login-card .login-error { margin: 9px 0 0; color: var(--danger); font-size: 12px; }
.login-card button { width: 100%; margin-top: 16px; height: 40px; }
small { display: block; margin-top: 16px; color: var(--text-muted); text-align: center; }
</style>
