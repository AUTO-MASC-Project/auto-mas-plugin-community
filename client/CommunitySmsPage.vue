<script setup lang="ts">
import { ElMessage } from 'element-plus'
import { ref, watch } from 'vue'
import { defaultCredentialName } from '../src/lib/community/display-names'
import { errorMessage, query, type Page } from '@auto-mas/plugin-sdk/web/api'
import CommunitySmsLogin from './CommunitySmsLogin.vue'
import './management.css'

type LoginContext = {
  channel: string
  channelId: string
  credential?: { id: string; name: string; userId: string }
  user?: { id: string; name: string }
  users: Array<{ id: string; name: string }>
  legacyProfileId?: string
}

const props = defineProps<{ page: Page }>()
const emit = defineEmits<{ changed: []; navigate: [href: string] }>()
const context = ref<LoginContext>()
const name = ref('')
const userId = ref('')
const error = ref('')

watch(() => props.page.path, async (path, _previous, cleanup) => {
  const controller = new AbortController()
  cleanup(() => controller.abort())
  context.value = undefined
  error.value = ''
  try {
    const result = await query('community.sms.context', { path }, controller.signal) as LoginContext
    if (controller.signal.aborted) return
    context.value = result
    name.value = result.credential?.name ?? defaultCredentialName(result.channel)
    userId.value = result.credential?.userId ?? result.user?.id ?? ''
  } catch (cause) {
    if (!controller.signal.aborted) error.value = errorMessage(cause)
  }
}, { immediate: true })

function saved(result: { credentialId: string }) {
  const base = `/community/credentials/${encodeURIComponent(result.credentialId)}`
  const profile = context.value?.legacyProfileId
  ElMessage.success(`${context.value?.channel ?? '社区'}登录成功，凭据已加密保存`)
  emit('changed')
  emit('navigate', profile ? `${base}/roles/new/${encodeURIComponent(profile)}` : base)
}
</script>

<template>
  <section class="management-panel sms-page" data-mas-surface="panel" :aria-label="`${context?.channel ?? '社区'}登录`">
    <el-alert v-if="error" :title="error" type="error" :closable="false" show-icon />
    <p v-else-if="!context" role="status">正在读取登录配置…</p>
    <template v-else>
      <div v-if="!context.user && !context.credential && context.users.length" class="sms-field">
        <label for="sms-credential-user">所属用户</label>
        <el-select id="sms-credential-user" v-model="userId" clearable placeholder="自动创建同名用户">
          <el-option v-for="user in context.users" :key="user.id" :label="user.name" :value="user.id" />
        </el-select>
      </div>
      <div class="sms-field">
        <label for="sms-credential-name">凭据称呼</label>
        <el-input id="sms-credential-name" v-model="name" maxlength="100" />
      </div>
      <CommunitySmsLogin :name="name" :channel-id="context.channelId" :channel="context.channel"
        :credential-id="context.credential?.id" :user-id="userId || undefined" @saved="saved" />
    </template>
  </section>
</template>

<style scoped>
.sms-page { display: grid; gap: 12px; width: min(100%, 620px); padding: 18px; }
.sms-field { display: grid; gap: 6px; }
.sms-field label { font-weight: 600; }
</style>
