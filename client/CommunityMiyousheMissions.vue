<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { ElDialog } from 'element-plus'
import 'element-plus/es/components/dialog/style/css'
import { act, errorMessage } from '@auto-mas/plugin-sdk/web/api'

type Challenge = { status: 'verification'; message: string; sessionId: string; gt: string; challenge: string }
type Outcome = Challenge | { status: 'partial' | 'completed' | 'already'; message: string }
const props = defineProps<{ credentialId: string; name: string }>()
const open = ref(false)
const busy = ref(false)
const challenge = ref<Challenge>()
const frame = ref<HTMLIFrameElement>()
const nonce = ref('')
const message = ref('')
const tone = ref<'info' | 'error' | 'warning' | 'success'>('info')
let disposed = false
const frameSrc = computed(() => challenge.value && nonce.value
  ? `/miyoushe-verification.html#${new URLSearchParams({ nonce: nonce.value, gt: challenge.value.gt, challenge: challenge.value.challenge })}` : '')

function cancel(sessionId = challenge.value?.sessionId) {
  if (sessionId) void act('community.missions.cancel', { id: props.credentialId, sessionId }).catch(() => undefined)
}

function reset() {
  cancel()
  challenge.value = undefined
  nonce.value = ''
  message.value = ''
}

async function run(proof?: unknown) {
  if (busy.value) return
  const sessionId = challenge.value?.sessionId
  challenge.value = undefined
  nonce.value = ''
  busy.value = true
  tone.value = 'info'
  message.value = '正在执行，请稍候。'
  try {
    const outcome = (sessionId
      ? await act('community.missions.verify', { id: props.credentialId, sessionId, proof })
      : await act('community.missions.run', { id: props.credentialId })) as Outcome
    if (disposed) {
      if (outcome.status === 'verification') cancel(outcome.sessionId)
      return
    }
    message.value = outcome.message
    if (outcome.status === 'verification') {
      challenge.value = outcome
      nonce.value = Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('')
    } else {
      tone.value = outcome.status === 'partial' ? 'warning' : 'success'
    }
  } catch (cause) {
    if (!disposed) {
      tone.value = 'error'
      message.value = errorMessage(cause)
    }
  } finally { busy.value = false }
}

function receive(event: MessageEvent) {
  if (event.origin !== 'null' || event.source !== frame.value?.contentWindow || event.data?.type !== 'mas-miyoushe-verification'
    || !nonce.value || event.data.nonce !== nonce.value) return
  if (event.data.state === 'verified') void run(event.data.proof)
  if (event.data.state === 'error') {
    reset()
    tone.value = 'error'
    message.value = '人机验证加载失败，请重新执行。'
  }
}

onMounted(() => window.addEventListener('message', receive))
onBeforeUnmount(() => {
  disposed = true
  cancel()
  window.removeEventListener('message', receive)
})
</script>

<template>
  <el-button size="small" @click="open = true">米游币任务</el-button>
  <ElDialog v-model="open" :title="`米游币任务 · ${name}`" width="min(480px, 94vw)" append-to-body
    :close-on-click-modal="false" :show-close="!busy" :close-on-press-escape="!busy" @closed="reset">
    <p>执行米游社今日剩余的讨论区签到、阅读、点赞和分享任务。</p>
    <el-alert v-if="message" :title="message" :type="tone" :closable="false" show-icon />
    <iframe v-if="frameSrc" ref="frame" :src="frameSrc" class="missions-captcha"
      title="米游社人机验证" sandbox="allow-scripts" referrerpolicy="no-referrer" />
    <template #footer>
      <el-button :disabled="busy" @click="open = false">关闭</el-button>
      <el-button v-if="!challenge && tone !== 'success'" type="primary" :loading="busy" @click="run()">
        执行剩余任务
      </el-button>
    </template>
  </ElDialog>
</template>

<style scoped>
.missions-captcha { margin-top: 12px; width: 100%; height: 300px; border: 1px solid var(--el-border-color); border-radius: 8px; background: white; }
</style>
