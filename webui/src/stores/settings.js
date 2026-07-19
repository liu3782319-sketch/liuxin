import { defineStore } from 'pinia'
import { ref } from 'vue'

export const useSettingsStore = defineStore('settings', () => {
  const bitrate = ref(8)
  const fps = ref(60)
  const latency = ref(28)
  const resolution = ref('1080x2400')
  const bwe = ref(true)
  const audio = ref(false)

  function setBitrate(v) { bitrate.value = v }
  function setFps(v) { fps.value = v }
  function setResolution(v) { resolution.value = v }
  function toggleBwe() { bwe.value = !bwe.value }
  function toggleAudio() { audio.value = !audio.value }

  return {
    bitrate,
    fps,
    latency,
    resolution,
    bwe,
    audio,
    setBitrate,
    setFps,
    setResolution,
    toggleBwe,
    toggleAudio
  }
})
