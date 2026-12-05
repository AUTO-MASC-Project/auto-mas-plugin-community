<script setup lang="ts">
import { Check, Refresh, Warning } from '@element-plus/icons-vue'
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { defaultCredentialName } from '../src/lib/community/display-names'
import { act, errorMessage, query, type Page } from '@auto-mas/plugin-sdk/web/api'
import './management.css'

type QrContext = {
  mode: 'create' | 'update'
  channelId: 'miyoushe' | 'skland'
  channel: string
  credential?: { id: string; name: string; userId: string; userName?: string }
  user?: { id: string; name: string }
  users: Array<{ id: string; name: string }>
  legacyProfileId?: string
  parent: string
  manualHref: string
}

type QrStartResponse = {
  sessionId: string
  channelId: 'miyoushe' | 'skland'
  channel: string
  qrImage: string
  expiresAt: string
}

type QrPollResponse =
  | { status: 'waiting' | 'scanned' | 'expired' | 'canceled'; message?: string }
  | { status: 'confirmed'; credentialId: string; credentialName: string; message: string }

type QrUiStatus = 'idle' | 'loading' | 'waiting' | 'scanned' | 'confirmed' | 'expired' | 'canceled' | 'error'

const props = defineProps<{ page: Page; refresh: number }>()
const emit = defineEmits<{ changed: []; navigate: [href: string] }>()

const POLL_INTERVAL_MS = 2000

const loadingContext = ref(true)
const contextError = ref('')
const qrContext = ref<QrContext>()
const name = ref('')
const selectedUserId = ref('')
const status = ref<QrUiStatus>('idle')
const statusMessage = ref('')
const qrImage = ref('')
const savedHref = ref('')
const sessionId = ref('')

let activeGeneration = 0
let pollTimer: number | undefined
let pollInFlight = false
let requestController: AbortController | undefined
let redirectTimer: number | undefined

const active = computed(() => status.value === 'waiting' || status.value === 'scanned')
const canStart = computed(() => Boolean(qrContext.value && name.value.trim()) && status.value !== 'loading' && status.value !== 'confirmed')
const scanGuide = computed(() => {
  if (qrContext.value?.channelId === 'skland') return '请打开森空岛或鹰角通行证 App 扫一扫，并在手机端确认登录。'
  return '请打开米游社 App 扫一扫，并在手机端确认登录。'
})

function clearTimers() {
  if (pollTimer !== undefined) {
    window.clearInterval(pollTimer)
    pollTimer = undefined
  }
  if (redirectTimer !== undefined) {
    window.clearTimeout(redirectTimer)
    redirectTimer = undefined
  }
}

function stopSession(notifyServer = true) {
  activeGeneration++
  clearTimers()
  requestController?.abort()
  requestController = undefined
  pollInFlight = false
  const current = sessionId.value
  sessionId.value = ''
  if (notifyServer && current) {
    void act('community.qr.cancel', { sessionId: current }).catch(() => undefined)
  }
}

async function loadContext() {
  stopSession(true)
  loadingContext.value = true
  contextError.value = ''
  status.value = 'idle'
  statusMessage.value = ''
  qrImage.value = ''
  savedHref.value = ''
  const path = props.page.path ?? window.location.pathname
  const controller = new AbortController()
  requestController = controller
  try {
    const loaded = await query<QrContext>('community.qr.context', { path }, controller.signal)
    if (controller.signal.aborted) return
    qrContext.value = loaded
    name.value = loaded.credential?.name ?? defaultCredentialName(loaded.channel)
    selectedUserId.value = loaded.user?.id ?? ''
  } catch (error) {
    if (controller.signal.aborted) return
    contextError.value = errorMessage(error)
  } finally {
    if (!controller.signal.aborted) loadingContext.value = false
  }
}

function successDestination(credentialId: string) {
  const base = `/community/credentials/${encodeURIComponent(credentialId)}`
  const legacyProfileId = qrContext.value?.legacyProfileId
  return legacyProfileId ? `${base}/roles/new/${encodeURIComponent(legacyProfileId)}` : base
}

async function pollOnce(generation: number) {
  if (generation !== activeGeneration || pollInFlight || !sessionId.value) return
  const currentSessionId = sessionId.value
  const signal = requestController?.signal
  pollInFlight = true
  try {
    const result = await act<QrPollResponse>('community.qr.poll', { sessionId: currentSessionId }, signal)
    if (generation !== activeGeneration) return
    if (result.status === 'waiting') {
      status.value = 'waiting'
      statusMessage.value = '等待手机端扫码…'
    } else if (result.status === 'scanned') {
      status.value = 'scanned'
      statusMessage.value = '已扫描二维码，请在手机端确认登录。'
    } else if (result.status === 'confirmed') {
      clearTimers()
      sessionId.value = ''
      qrImage.value = ''
      status.value = 'confirmed'
      statusMessage.value = result.message || '扫码登录成功，凭据已加密保存。'
      const href = successDestination(result.credentialId)
      savedHref.value = href
      emit('changed')
      redirectTimer = window.setTimeout(() => {
        if (generation === activeGeneration) emit('navigate', href)
      }, 900)
    } else if (result.status === 'expired') {
      clearTimers()
      sessionId.value = ''
      qrImage.value = ''
      status.value = 'expired'
      statusMessage.value = result.message || '二维码已过期，请重新生成。'
    } else if (result.status === 'canceled') {
      clearTimers()
      sessionId.value = ''
      qrImage.value = ''
      status.value = 'canceled'
      statusMessage.value = result.message || '手机端已取消登录。'
    }
  } catch (error) {
    if (generation !== activeGeneration || signal?.aborted) return
    clearTimers()
    sessionId.value = ''
    status.value = 'error'
    statusMessage.value = errorMessage(error)
  } finally {
    if (generation === activeGeneration) pollInFlight = false
  }
}

async function startQr() {
  const ctx = qrContext.value
  const trimmedName = name.value.trim()
  if (!ctx || !trimmedName) return
  stopSession(true)
  const generation = ++activeGeneration
  const controller = new AbortController()
  requestController = controller
  status.value = 'loading'
  statusMessage.value = '正在生成二维码…'
  qrImage.value = ''
  savedHref.value = ''

  try {
    const input: Record<string, string> = { name: trimmedName }
    if (ctx.credential) {
      input.id = ctx.credential.id
    } else {
      input.channelId = ctx.channelId
      const ownerId = ctx.user?.id || selectedUserId.value
      if (ownerId) input.userId = ownerId
    }
    const created = await act<QrStartResponse>('community.qr.start', input, controller.signal)
    if (generation !== activeGeneration || controller.signal.aborted) return
    if (!created.qrImage.startsWith('data:image/svg+xml;base64,')) {
      throw new Error('后端返回的二维码格式无效')
    }
    sessionId.value = created.sessionId
    qrImage.value = created.qrImage
    status.value = 'waiting'
    statusMessage.value = '等待手机端扫码…'
    pollTimer = window.setInterval(() => {
      void pollOnce(generation)
    }, POLL_INTERVAL_MS)
  } catch (error) {
    if (generation !== activeGeneration || controller.signal.aborted) return
    status.value = 'error'
    statusMessage.value = errorMessage(error)
  }
}

function cancelQr() {
  stopSession(true)
  status.value = 'idle'
  statusMessage.value = ''
  qrImage.value = ''
}

watch(() => props.page.path, () => {
  void loadContext()
})

onMounted(() => {
  void loadContext()
})

onBeforeUnmount(() => {
  stopSession(true)
})
</script>

<template>
  <section class="management-panel qr-panel" data-mas-surface="panel" aria-label="扫码登录" :aria-busy="loadingContext || status === 'loading'">
    <header class="management-heading">
      <h2>{{ qrContext ? `${qrContext.channel}扫码登录` : '扫码登录' }}</h2>
      <span v-if="qrContext?.user" class="management-count">用户：{{ qrContext.user.name }}</span>
      <span v-else-if="qrContext?.credential?.userName" class="management-count">用户：{{ qrContext.credential.userName }}</span>
    </header>

    <div class="qr-body">
      <el-alert v-if="contextError" :title="contextError" type="error" :closable="false" show-icon />

      <div v-else-if="loadingContext" class="qr-loading" role="status">正在准备扫码环境…</div>

      <template v-else-if="qrContext">
        <div class="qr-form">
          <label v-if="qrContext.mode === 'create' && !qrContext.user && qrContext.users.length" class="qr-field">
            <span>所属用户</span>
            <select v-model="selectedUserId" class="qr-input" :disabled="active || status === 'loading' || status === 'confirmed'">
              <option value="">自动创建同名用户</option>
              <option v-for="user in qrContext.users" :key="user.id" :value="user.id">{{ user.name }}</option>
            </select>
          </label>

          <label class="qr-field">
            <span>凭据称呼</span>
            <input
              v-model="name"
              type="text"
              maxlength="100"
              class="qr-input"
              placeholder="例如：日常米游社"
              :disabled="active || status === 'loading' || status === 'confirmed'"
            />
          </label>

          <p class="qr-note">
            扫码确认后，后端会自动完成授权换票并将凭据加密保存在本机，敏感 Token 不会返回到浏览器页面。
          </p>

          <div class="qr-actions">
            <el-button
              v-if="status === 'idle' || status === 'expired' || status === 'canceled' || status === 'error'"
              type="primary"
              :disabled="!canStart"
              :icon="Refresh"
              @click="startQr"
            >
              {{ status === 'idle' ? '生成二维码' : '重新生成二维码' }}
            </el-button>
            <el-button v-else-if="status === 'loading'" type="primary" loading disabled>正在生成二维码…</el-button>
            <el-button v-else-if="active" @click="cancelQr">取消扫码</el-button>
            <el-button v-if="savedHref" tag="a" :href="savedHref">前往凭据详情</el-button>
          </div>
        </div>

        <div v-if="qrImage || status !== 'idle'" class="qr-stage" data-mas-surface="inset" role="status" aria-live="polite">
          <div v-if="qrImage" class="qr-frame">
            <img :src="qrImage" :alt="`${qrContext.channel}扫码登录二维码`" class="qr-image" width="224" height="224" />
          </div>

          <p class="qr-status" :class="`qr-status-${status}`">
            <Check v-if="status === 'confirmed'" class="qr-status-icon" aria-hidden="true" />
            <Warning v-else-if="status === 'expired' || status === 'canceled' || status === 'error'" class="qr-status-icon" aria-hidden="true" />
            <span>{{ statusMessage }}</span>
          </p>

          <p v-if="active" class="qr-guide">{{ scanGuide }}</p>
        </div>
      </template>
    </div>
  </section>
</template>

<style scoped>
.qr-body { padding: 18px; display: flex; flex-direction: column; gap: 18px; }
.qr-loading { color: var(--muted); font-size: 13px; }
.qr-form { display: flex; flex-direction: column; gap: 14px; max-width: 460px; }
.qr-field { display: flex; flex-direction: column; gap: 6px; font-size: 13px; color: var(--mas-text); }
.qr-field span { font-weight: 500; }
.qr-input {
  width: 100%;
  box-sizing: border-box;
  padding: 8px 11px;
  border: 1px solid var(--line);
  border-radius: 7px;
  background: var(--mas-surface);
  color: var(--mas-text);
  font-size: 14px;
}
.qr-input:disabled { opacity: 0.65; cursor: not-allowed; }
.qr-note { margin: 0; font-size: 12.5px; line-height: 1.6; color: var(--muted); }
.qr-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; }
.qr-stage {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 12px;
  padding: 20px;
  border: 1px solid var(--line);
  border-radius: 10px;
  background: var(--mas-subtle);
  max-width: 360px;
}
.qr-frame {
  padding: 10px;
  border-radius: 10px;
  background: #ffffff;
  border: 1px solid rgba(0, 0, 0, 0.08);
  line-height: 0;
}
.qr-image { display: block; width: 224px; height: 224px; image-rendering: pixelated; }
.qr-status {
  margin: 0;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 14px;
  font-weight: 500;
  text-align: center;
}
.qr-status-icon { width: 16px; height: 16px; flex: none; }
.qr-status-waiting, .qr-status-loading { color: var(--el-color-primary); }
.qr-status-scanned { color: var(--el-color-warning); }
.qr-status-confirmed { color: var(--el-color-success); }
.qr-status-expired, .qr-status-canceled, .qr-status-error { color: var(--el-color-danger); }
.qr-guide { margin: 0; font-size: 12.5px; color: var(--muted); text-align: center; line-height: 1.5; }
</style>
