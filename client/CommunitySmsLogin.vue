<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, useId, watch } from 'vue'
import { act, errorMessage } from '@auto-mas/plugin-sdk/web/api'

type SmsSession = { sessionId: string; captchaId: string; expiresAt: string }
type SavedCredential = { credentialId: string; credentialName: string }
const props = defineProps<{ name: string; channelId: string; channel: string; credentialId?: string; userId?: string }>()
const emit = defineEmits<{ saved: [result: SavedCredential] }>()

const fieldsId = useId()
const phone = ref('')
const code = ref('')
const session = ref<SmsSession>()
const frame = ref<HTMLIFrameElement>()
const nonce = ref('')
const busy = ref(false)
const sent = ref(false)
const wait = ref(0)
const hint = ref('')
const error = ref('')
let generation = 0
let countdown: number | undefined
let loadTimer: number | undefined

const validPhone = computed(() => /^1[3-9]\d{9}$/u.test(phone.value.trim()))
const isJiao = computed(() => props.channelId === 'jiaojiaojiao')
const validCode = computed(() => (isJiao.value ? /^\d{4,8}$/u : /^\d{6}$/u).test(code.value.trim()))
const frameUrl = computed(() => nonce.value && session.value
  ? `/${isJiao.value ? 'jiaojiaojiao' : 'kuro'}-verification.html#${new URLSearchParams({ nonce: nonce.value, captchaId: session.value.captchaId })}` : '')

function closeVerification() {
  nonce.value = ''
  window.clearTimeout(loadTimer)
}

function cancelSession() {
  generation++
  closeVerification()
  window.clearInterval(countdown)
  const id = session.value?.sessionId
  session.value = undefined
  if (id) void act('community.sms.cancel', { sessionId: id }).catch(() => undefined)
  busy.value = false
  sent.value = false
  wait.value = 0
  code.value = ''
  hint.value = ''
  error.value = ''
}

async function startVerification() {
  if (!validPhone.value || !props.name.trim() || busy.value || nonce.value || wait.value) return
  if (session.value && Date.parse(session.value.expiresAt) <= Date.now()) cancelSession()
  const current = generation
  busy.value = true
  error.value = ''
  hint.value = ''
  try {
    if (!session.value) {
      const created = await act('community.sms.start', {
        phone: phone.value.trim(), name: props.name.trim(), id: props.credentialId, userId: props.userId, channelId: props.channelId,
      }) as SmsSession
      if (current !== generation) {
        void act('community.sms.cancel', { sessionId: created.sessionId }).catch(() => undefined)
        return
      }
      session.value = created
    }
    nonce.value = Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('')
    loadTimer = window.setTimeout(() => failVerification('验证服务加载超时，请重新获取验证码。'), 25000)
  } catch (cause) {
    if (current === generation) error.value = errorMessage(cause)
  } finally {
    if (current === generation) busy.value = false
  }
}

function failVerification(message: string) {
  closeVerification()
  error.value = message
}

function startCountdown(seconds: number) {
  window.clearInterval(countdown)
  const readyAt = Date.now() + seconds * 1000
  wait.value = seconds
  countdown = window.setInterval(() => {
    wait.value = Math.max(0, Math.ceil((readyAt - Date.now()) / 1000))
    if (!wait.value) window.clearInterval(countdown)
  }, 1000)
}

async function sendSms(proof: unknown) {
  const id = session.value?.sessionId
  if (!id || busy.value) return
  const current = generation
  busy.value = true
  try {
    const result = await act('community.sms.send', { sessionId: id, verification: proof }) as { retryAfter: number }
    if (current !== generation) return
    sent.value = true
    hint.value = isJiao.value ? '短信已发送，请输入收到的验证码。' : '短信已发送，请输入六位验证码。'
    startCountdown(result.retryAfter)
  } catch (cause) {
    if (current === generation) error.value = errorMessage(cause)
  } finally {
    if (current === generation) busy.value = false
  }
}

function receiveVerification(event: MessageEvent) {
  if (!nonce.value || event.source !== frame.value?.contentWindow || event.origin !== 'null') return
  const data = event.data
  if (!data || data.type !== `mas-${isJiao.value ? 'jiaojiaojiao' : 'kuro'}-verification` || data.nonce !== nonce.value) return
  if (data.state === 'ready') window.clearTimeout(loadTimer)
  if (data.state === 'error') failVerification(`无法加载${props.channel}人机验证，请重新获取验证码。`)
  if (data.state === 'closed') closeVerification()
  if (data.state === 'verified') {
    closeVerification()
    void sendSms(data.proof)
  }
}

async function login() {
  const id = session.value?.sessionId
  if (!id || !sent.value || !validCode.value || busy.value) return
  const current = generation
  busy.value = true
  error.value = ''
  try {
    const saved = await act('community.sms.login', { sessionId: id, smsCode: code.value.trim() }) as SavedCredential
    if (current !== generation) return
    session.value = undefined
    cancelSession()
    phone.value = ''
    emit('saved', saved)
  } catch (cause) {
    if (current === generation) error.value = errorMessage(cause)
  } finally {
    if (current === generation) busy.value = false
  }
}

watch(() => [props.name, props.credentialId, props.userId, props.channelId], cancelSession)
onMounted(() => window.addEventListener('message', receiveVerification))
onBeforeUnmount(() => {
  window.removeEventListener('message', receiveVerification)
  cancelSession()
})
</script>

<template>
  <div class="community-sms" :aria-label="`${channel}短信登录`">
    <div class="dialog-field">
      <label class="dialog-label" :for="`${fieldsId}-phone`">手机号</label>
      <el-input :id="`${fieldsId}-phone`" v-model="phone" type="tel" inputmode="numeric" autocomplete="off"
        placeholder="中国大陆手机号" maxlength="11" :disabled="!!session || busy" />
    </div>
    <div class="community-sms-actions">
      <el-button :disabled="!validPhone || !name.trim() || !!nonce || !!wait || busy" @click="startVerification">
        {{ wait ? `${wait} 秒后可重发` : sent ? '重新发送验证码' : '获取短信验证码' }}
      </el-button>
      <el-button v-if="session" :disabled="busy" @click="cancelSession">更换手机号</el-button>
    </div>
    <div v-if="frameUrl" class="community-sms-verification" data-mas-surface="inset">
      <iframe :key="nonce" ref="frame" :src="frameUrl" :title="`${channel}人机验证`"
        :sandbox="isJiao ? 'allow-scripts' : 'allow-scripts allow-popups'" referrerpolicy="no-referrer" />
      <el-button @click="closeVerification">取消验证</el-button>
    </div>
    <div class="dialog-field">
      <label class="dialog-label" :for="`${fieldsId}-code`">短信验证码</label>
      <el-input :id="`${fieldsId}-code`" v-model="code" inputmode="numeric" autocomplete="one-time-code" :maxlength="isJiao ? 8 : 6"
        :disabled="!sent || busy" @keydown.enter.prevent="login" />
    </div>
    <p v-if="hint" class="dialog-hint" role="status">{{ hint }}</p>
    <el-alert v-if="error" :title="error" type="error" :closable="false" show-icon />
    <div class="community-sms-actions">
      <el-button type="primary" :loading="busy" :disabled="!sent || !validCode || !!nonce" @click="login">登录并保存凭据</el-button>
    </div>
  </div>
</template>

<style scoped>
.community-sms { display: grid; gap: 12px; }
.dialog-field { display: grid; gap: 6px; }
.dialog-label { font-weight: 600; }
.dialog-hint { color: var(--mas-muted); }
.community-sms-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
.community-sms-actions .el-button + .el-button { margin-left: 0; }
.community-sms-verification { display: grid; justify-items: end; overflow: hidden; border: 1px solid var(--mas-border); border-radius: 8px; }
.community-sms-verification iframe { display: block; width: 100%; height: min(380px, 56vh); border: 0; }
</style>
