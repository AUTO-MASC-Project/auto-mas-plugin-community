<script setup lang="ts">
import { onBeforeUnmount, ref, useId } from 'vue'
import { act, errorMessage } from '@auto-mas/plugin-sdk/web/api'

const props = defineProps<{ name: string; credentialId?: string; userId?: string }>()
const emit = defineEmits<{ saved: [] }>()
const id = useId()
const username = ref('')
const password = ref('')
const error = ref('')
const busy = ref(false)
let disposed = false

async function login() {
  if (busy.value || !props.name.trim() || !username.value.trim() || !password.value) return
  const secret = password.value
  password.value = ''
  error.value = ''
  busy.value = true
  try {
    await act('community.password.login', { id: props.credentialId, userId: props.userId, name: props.name.trim(), username: username.value.trim(), password: secret })
    if (!disposed) emit('saved')
  } catch (cause) { if (!disposed) error.value = errorMessage(cause) }
  finally { busy.value = false }
}
onBeforeUnmount(() => { disposed = true; password.value = ''; username.value = '' })
</script>

<template>
  <form class="community-password" @submit.prevent="login">
    <label :for="`${id}-account`">塔吉多账号</label>
    <el-input :id="`${id}-account`" v-model="username" placeholder="账号或手机号" autocomplete="off" maxlength="150" :disabled="busy" />
    <label :for="`${id}-password`">密码</label>
    <el-input :id="`${id}-password`" v-model="password" autocomplete="off" type="password" maxlength="512" :disabled="busy" />
    <el-alert v-if="error" :title="error" type="error" :closable="false" show-icon />
    <el-button type="primary" native-type="submit" :loading="busy" :disabled="!username.trim() || !password || !name.trim()">登录并保存凭据</el-button>
  </form>
</template>

<style scoped>
.community-password { display: grid; gap: 8px; }
.community-password .el-button { justify-self: start; }
</style>
