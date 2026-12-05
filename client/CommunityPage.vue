<script setup lang="ts">
import {
  ArrowRight,
  Calendar,
  Check,
  Clock,
  Collection,
  Delete,
  Edit,
  Plus,
  Rank,
  Refresh,
  Search,
  User,
  Warning,
} from '@element-plus/icons-vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { defaultCredentialName, defaultRoleName, defaultUserName } from '../src/lib/community/display-names'
import { act, errorMessage, query, type Page } from '@auto-mas/plugin-sdk/web/api'
import CommunitySmsLogin from './CommunitySmsLogin.vue'
import CommunityPasswordLogin from './CommunityPasswordLogin.vue'
import CommunityMiyousheMissions from './CommunityMiyousheMissions.vue'
import './management.css'

type ServerOption = { label: string; value: string }

type ProfileInfo = {
  id: string
  title: string
  roleRequired: boolean
  serverRequired: boolean
  serverHint?: string
  serverOptions?: ServerOption[]
  canReadActivity: boolean
}

type ChannelInfo = {
  id: string
  title: string
  credentialHint: string
  supportsQr: boolean
  supportsSms: boolean
  supportsPassword: boolean
  supportsSync: boolean
  officialLoginUrl?: string
  profiles: ProfileInfo[]
}

type UserInfo = {
  id: string
  name: string
  credentialCount: number
}

type RoleMetric = {
  label: string
  value: string
  unit?: string
}

type RoleInfo = {
  id: string
  name: string
  userId: string
  userName?: string
  credentialId: string
  credentialName?: string
  profileId: string
  game: string
  provider: string
  roleUid?: string
  server?: string
  serverLabel?: string
  enabled: boolean
  dailyAt?: string
  status?: string
  time?: string
  message?: string
  canReadActivity: boolean
  activityStatus?: string
  activityTime?: string
  activitySummary?: string
  canSign: boolean
  supportsSign?: boolean
  lastAttemptTime?: string
  activityNote?: string
  metrics: RoleMetric[]
}

type CredentialInfo = {
  id: string
  userId: string
  userName?: string
  name: string
  channelId: string
  channel: string
  roleCount: number
  supportsQr: boolean
  supportsSms: boolean
  supportsPassword: boolean
  supportsSync: boolean
  officialLoginUrl?: string
  roles: RoleInfo[]
}

type WorkbenchData = {
  gachaEnabled?: boolean
  channels: ChannelInfo[]
  users: UserInfo[]
  credentials: CredentialInfo[]
}

type QrStartResponse = {
  sessionId: string
  channelId: string
  channel: string
  qrImage: string
  expiresAt: string
}

type QrPollResponse =
  | { status: 'waiting' | 'scanned' | 'expired' | 'canceled'; message?: string }
  | { status: 'confirmed'; credentialId: string; credentialName: string; message: string }

type QrUiStatus = 'idle' | 'loading' | 'waiting' | 'scanned' | 'confirmed' | 'expired' | 'canceled' | 'error'
type CredentialTab = 'qr' | 'sms' | 'password' | 'manual'

const props = defineProps<{ page: Page; refresh: number }>()
const emit = defineEmits<{ changed: [] }>()

const loading = ref(true)
const loadError = ref('')
const workbench = ref<WorkbenchData>({ channels: [], users: [], credentials: [] })
const channelFilter = ref('all')
const keyword = ref('')
const collapsed = reactive(new Set<string>())
const busyKeys = reactive(new Set<string>())
const roleErrors = reactive(new Map<string, string>())
const credentialNotices = reactive(new Map<string, { tone: 'success' | 'error'; text: string }>())
const draggingCredential = ref('')
const credentialDrop = ref<{ target: string; after: boolean }>()
const reorderingCredentials = ref(false)

let loadController: AbortController | undefined

// Credential dialog state
const credentialDialogOpen = ref(false)
const credentialMode = ref<'create' | 'edit'>('create')
const credentialEditId = ref('')
const credentialTab = ref<CredentialTab>('qr')
const credChannelId = ref('miyoushe')
const credUserId = ref('')
const credName = ref('')
const credSecret = ref('')
const credSaving = ref(false)
const credError = ref('')

// QR state inside credential dialog
const qrStatus = ref<QrUiStatus>('idle')
const qrMessage = ref('')
const qrImage = ref('')
const qrSessionId = ref('')
let qrGeneration = 0
let qrPollTimer: number | undefined
let qrPollInFlight = false
let qrController: AbortController | undefined

// Role dialog state
const roleDialogOpen = ref(false)
const roleMode = ref<'create' | 'edit'>('create')
const roleEditId = ref('')
const roleCredentialId = ref('')
const roleChannelId = ref('')
const roleProfileId = ref('')
const roleName = ref('')
const roleUid = ref('')
const roleServer = ref('')
const roleSaving = ref(false)
const roleError = ref('')

// Schedule dialog state
const scheduleDialogOpen = ref(false)
const scheduleRole = ref<RoleInfo>()
const scheduleEnabled = ref(false)
const scheduleTime = ref('08:30')
const scheduleSaving = ref(false)
const scheduleError = ref('')

// User management dialog state
const userDialogOpen = ref(false)
const newUserName = ref(defaultUserName)
const userSaving = ref(false)
const userError = ref('')

const channelsMap = computed(() => new Map(workbench.value.channels.map(ch => [ch.id, ch])))

const activeCredChannel = computed(() => channelsMap.value.get(credChannelId.value) ?? workbench.value.channels[0])
const activeRoleChannel = computed(() => channelsMap.value.get(roleChannelId.value))
const activeRoleProfile = computed(() =>
  activeRoleChannel.value?.profiles.find(p => p.id === roleProfileId.value) ?? activeRoleChannel.value?.profiles[0],
)
const activeRoleServerOptions = computed(() => {
  const options = [...(activeRoleProfile.value?.serverOptions ?? [])]
  if (roleServer.value && !options.some(opt => opt.value === roleServer.value)) {
    options.push({ label: roleServer.value, value: roleServer.value })
  }
  return options
})

const totalRoles = computed(() => workbench.value.credentials.reduce((sum, cred) => sum + cred.roles.length, 0))

const filteredCredentials = computed(() => {
  const term = keyword.value.trim().toLowerCase()
  return workbench.value.credentials.flatMap(cred => {
    if (channelFilter.value !== 'all' && cred.channelId !== channelFilter.value) return []
    if (!term) return [cred]
    const matchesCred = [cred.name, cred.channel, cred.userName]
      .some(value => value?.toLowerCase().includes(term))
    const matchedRoles = cred.roles.filter(role =>
      [role.name, role.game, role.serverLabel, role.server, role.roleUid]
        .some(value => value?.toLowerCase().includes(term)),
    )
    if (matchesCred) return [cred]
    if (matchedRoles.length) return [{ ...cred, roles: matchedRoles }]
    return []
  })
})

const allowCredentialReorder = computed(() => !keyword.value.trim() && channelFilter.value === 'all'
  && workbench.value.credentials.length > 1 && !reorderingCredentials.value)

function startCredentialDrag(event: DragEvent, id: string) {
  if (!allowCredentialReorder.value || !event.dataTransfer) { event.preventDefault(); return }
  draggingCredential.value = id
  event.dataTransfer.effectAllowed = 'move'
  event.dataTransfer.setData('text/plain', id)
}

function highlightCredentialDrop(event: DragEvent, target: string) {
  if (!allowCredentialReorder.value || !draggingCredential.value || draggingCredential.value === target) return
  event.preventDefault()
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'move'
  const bounds = (event.currentTarget as HTMLElement).getBoundingClientRect()
  credentialDrop.value = { target, after: event.clientY >= bounds.top + bounds.height / 2 }
}

function endCredentialDrag() {
  draggingCredential.value = ''
  credentialDrop.value = undefined
}

async function moveCredential(id: string, target: string, after: boolean) {
  if (!allowCredentialReorder.value || id === target) return
  reorderingCredentials.value = true
  try {
    await act('community.credential.move', { id, target, after })
    await loadWorkbench()
  } catch (cause) { ElMessage.error(errorMessage(cause)) }
  finally { reorderingCredentials.value = false }
}

function dropCredential(event: DragEvent, target: string) {
  const id = draggingCredential.value
  const drop = credentialDrop.value
  endCredentialDrag()
  if (!id || drop?.target !== target) return
  event.preventDefault()
  void moveCredential(id, target, drop.after)
}

function leaveCredential(event: DragEvent, target: string) {
  const next = event.relatedTarget
  if (credentialDrop.value?.target === target && (!(next instanceof Node) || !(event.currentTarget as HTMLElement).contains(next))) {
    credentialDrop.value = undefined
  }
}

function moveCredentialByKey(event: KeyboardEvent, id: string, offset: -1 | 1) {
  const credentials = workbench.value.credentials
  const target = credentials[credentials.findIndex(row => row.id === id) + offset]
  if (!allowCredentialReorder.value || !target) return
  event.preventDefault()
  void moveCredential(id, target.id, offset > 0)
}

const qrActive = computed(() => qrStatus.value === 'waiting' || qrStatus.value === 'scanned')

function isBusy(key: string) {
  return busyKeys.has(key)
}

function isExpanded(credentialId: string) {
  return keyword.value.trim() ? true : !collapsed.has(credentialId)
}

function toggleExpand(credentialId: string) {
  if (collapsed.has(credentialId)) collapsed.delete(credentialId)
  else collapsed.add(credentialId)
}

function expandAll(open: boolean) {
  if (open) collapsed.clear()
  else for (const cred of workbench.value.credentials) collapsed.add(cred.id)
}

function signTagType(status?: string): 'success' | 'warning' | 'danger' | 'info' {
  if (!status) return 'info'
  if (status.includes('已签') || status.includes('成功')) return 'success'
  if (status.includes('验证')) return 'warning'
  if (status.includes('失败') || status.includes('失效')) return 'danger'
  return 'info'
}

function activityTagType(status?: string): 'success' | 'warning' | 'danger' | 'info' {
  if (!status) return 'info'
  if (status === '已获取') return 'success'
  if (status === '需要验证') return 'warning'
  if (status === '查询失败') return 'danger'
  return 'info'
}

async function loadWorkbench(silent = false) {
  loadController?.abort()
  const controller = new AbortController()
  loadController = controller
  if (!silent) loading.value = true
  loadError.value = ''
  try {
    const data = await query<WorkbenchData>('community.workbench', {}, controller.signal)
    if (controller.signal.aborted) return
    workbench.value = data
  } catch (cause) {
    if (!controller.signal.aborted) loadError.value = errorMessage(cause)
  } finally {
    if (!controller.signal.aborted) loading.value = false
  }
}

watch(() => props.refresh, () => {
  void loadWorkbench(true)
})

onMounted(() => {
  void loadWorkbench(false)
})

onBeforeUnmount(() => {
  loadController?.abort()
  stopQrSession(true)
})

// ---- QR Helpers ----
function clearQrTimers() {
  if (qrPollTimer !== undefined) {
    window.clearInterval(qrPollTimer)
    qrPollTimer = undefined
  }
}

function stopQrSession(notifyServer = true) {
  qrGeneration++
  clearQrTimers()
  qrController?.abort()
  qrController = undefined
  qrPollInFlight = false
  const current = qrSessionId.value
  qrSessionId.value = ''
  if (notifyServer && current) {
    void act('community.qr.cancel', { sessionId: current }).catch(() => undefined)
  }
}

function resetQrUi() {
  stopQrSession(true)
  qrStatus.value = 'idle'
  qrMessage.value = ''
  qrImage.value = ''
}

async function pollQrOnce(generation: number) {
  if (generation !== qrGeneration || qrPollInFlight || !qrSessionId.value) return
  const currentId = qrSessionId.value
  const signal = qrController?.signal
  qrPollInFlight = true
  try {
    const result = await act<QrPollResponse>('community.qr.poll', { sessionId: currentId }, signal)
    if (generation !== qrGeneration) return
    if (result.status === 'waiting') {
      qrStatus.value = 'waiting'
      qrMessage.value = '等待手机端扫码…'
    } else if (result.status === 'scanned') {
      qrStatus.value = 'scanned'
      qrMessage.value = '已扫码，请在手机端点击确认登录。'
    } else if (result.status === 'confirmed') {
      clearQrTimers()
      qrSessionId.value = ''
      qrImage.value = ''
      qrStatus.value = 'confirmed'
      qrMessage.value = result.message || '扫码登录成功，凭据已加密保存。'
      ElMessage.success('扫码登录成功，凭据已加密保存')
      emit('changed')
      await loadWorkbench(true)
      window.setTimeout(() => {
        if (generation === qrGeneration) credentialDialogOpen.value = false
      }, 700)
    } else if (result.status === 'expired') {
      clearQrTimers()
      qrSessionId.value = ''
      qrImage.value = ''
      qrStatus.value = 'expired'
      qrMessage.value = result.message || '二维码已过期，请重新生成。'
    } else if (result.status === 'canceled') {
      clearQrTimers()
      qrSessionId.value = ''
      qrImage.value = ''
      qrStatus.value = 'canceled'
      qrMessage.value = result.message || '手机端已取消登录。'
    }
  } catch (cause) {
    if (generation !== qrGeneration || signal?.aborted) return
    clearQrTimers()
    qrSessionId.value = ''
    qrStatus.value = 'error'
    qrMessage.value = errorMessage(cause)
  } finally {
    if (generation === qrGeneration) qrPollInFlight = false
  }
}

async function startQrLogin() {
  const channel = activeCredChannel.value
  const trimmedName = credName.value.trim()
  if (!channel || !trimmedName) {
    credError.value = '请先填写凭据称呼'
    return
  }
  credError.value = ''
  stopQrSession(true)
  const generation = ++qrGeneration
  const controller = new AbortController()
  qrController = controller
  qrStatus.value = 'loading'
  qrMessage.value = '正在生成二维码…'
  qrImage.value = ''
  try {
    const input: Record<string, string> = { name: trimmedName }
    if (credentialMode.value === 'edit') {
      input.id = credentialEditId.value
    } else {
      input.channelId = channel.id
      if (credUserId.value) input.userId = credUserId.value
    }
    const created = await act<QrStartResponse>('community.qr.start', input, controller.signal)
    if (generation !== qrGeneration || controller.signal.aborted) return
    if (!created.qrImage.startsWith('data:image/svg+xml;base64,')) {
      throw new Error('后端返回的二维码格式无效')
    }
    qrSessionId.value = created.sessionId
    qrImage.value = created.qrImage
    qrStatus.value = 'waiting'
    qrMessage.value = '等待手机端扫码…'
    qrPollTimer = window.setInterval(() => {
      void pollQrOnce(generation)
    }, 2000)
  } catch (cause) {
    if (generation !== qrGeneration || controller.signal.aborted) return
    qrStatus.value = 'error'
    qrMessage.value = errorMessage(cause)
  }
}

// ---- Credential Actions ----
function preferredCredentialTab(channel?: ChannelInfo): CredentialTab {
  return channel?.supportsQr ? 'qr' : channel?.supportsSms ? 'sms' : channel?.supportsPassword ? 'password' : 'manual'
}

function openCreateCredential(preferredChannelId?: string) {
  resetQrUi()
  credentialMode.value = 'create'
  credentialEditId.value = ''
  const defaultChannel = preferredChannelId && channelsMap.value.has(preferredChannelId)
    ? preferredChannelId
    : (workbench.value.channels.find(c => c.id === 'miyoushe')?.id ?? workbench.value.channels[0]?.id ?? 'miyoushe')
  credChannelId.value = defaultChannel
  const ch = channelsMap.value.get(defaultChannel)
  credentialTab.value = preferredCredentialTab(ch)
  credUserId.value = ''
  credName.value = defaultCredentialName(ch?.title)
  credSecret.value = ''
  credError.value = ''
  credentialDialogOpen.value = true
}

function openEditCredential(cred: CredentialInfo, tab: CredentialTab = 'manual') {
  resetQrUi()
  credentialMode.value = 'edit'
  credentialEditId.value = cred.id
  credChannelId.value = cred.channelId
  credUserId.value = cred.userId
  credName.value = cred.name
  credSecret.value = ''
  credError.value = ''
  credentialTab.value = tab
  credentialDialogOpen.value = true
}

function handleChannelChange(nextChannelId: string) {
  const previousName = defaultCredentialName(activeCredChannel.value?.title)
  resetQrUi()
  credChannelId.value = nextChannelId
  const ch = channelsMap.value.get(nextChannelId)
  if (ch) {
    credentialTab.value = preferredCredentialTab(ch)
    if (credentialMode.value === 'create' && (!credName.value.trim() || credName.value === previousName)) {
      credName.value = defaultCredentialName(ch.title)
    }
  }
}

async function saveLoginCredential() {
  const channel = activeCredChannel.value?.title ?? '社区'
  credentialDialogOpen.value = false
  ElMessage.success(`${channel}登录成功，凭据已加密保存`)
  emit('changed')
  await loadWorkbench(true)
}

async function submitManualCredential() {
  const name = credName.value.trim()
  if (!name) {
    credError.value = '请填写凭据称呼'
    return
  }
  if (credentialMode.value === 'create' && !credSecret.value.trim()) {
    credError.value = '请填写社区凭据'
    return
  }
  credSaving.value = true
  credError.value = ''
  try {
    await act('community.credential.save', {
      ...(credentialMode.value === 'edit' ? { id: credentialEditId.value } : { channelId: credChannelId.value }),
      ...(credentialMode.value === 'create' && credUserId.value ? { userId: credUserId.value } : {}),
      name,
      ...(credSecret.value.trim() ? { credential: credSecret.value.trim() } : {}),
    })
    ElMessage.success(credentialMode.value === 'edit' ? '凭据已更新' : '凭据已保存')
    credentialDialogOpen.value = false
    emit('changed')
    await loadWorkbench(true)
  } catch (cause) {
    credError.value = errorMessage(cause)
  } finally {
    credSaving.value = false
  }
}

async function syncCredentialRoles(cred: CredentialInfo) {
  const key = `sync:${cred.id}`
  if (isBusy(key)) return
  busyKeys.add(key)
  credentialNotices.delete(cred.id)
  try {
    const res = await act(
      'community.credential.sync-roles',
      { id: cred.id },
    ) as { message: string }
    credentialNotices.set(cred.id, { tone: 'success', text: res.message })
    ElMessage.success(res.message)
    collapsed.delete(cred.id)
    emit('changed')
    await loadWorkbench(true)
  } catch (cause) {
    const msg = errorMessage(cause)
    credentialNotices.set(cred.id, { tone: 'error', text: msg })
    ElMessage.error(msg)
  } finally {
    busyKeys.delete(key)
  }
}

async function deleteCredential(cred: CredentialInfo) {
  try {
    await ElMessageBox.confirm(`确认删除凭据「${cred.name}」吗？`, '删除凭据', {
      type: 'warning',
      confirmButtonText: '删除',
      cancelButtonText: '取消',
    })
  } catch {
    return
  }
  const key = `del-cred:${cred.id}`
  busyKeys.add(key)
  try {
    await act('community.credential.remove', { id: cred.id, confirmed: true })
    ElMessage.success('凭据已删除')
    emit('changed')
    await loadWorkbench(true)
  } catch (cause) {
    ElMessage.error(errorMessage(cause))
  } finally {
    busyKeys.delete(key)
  }
}

// ---- Role Actions ----
function openCreateRole(cred: CredentialInfo) {
  const channel = channelsMap.value.get(cred.channelId)
  if (!channel?.profiles.length) return
  roleMode.value = 'create'
  roleEditId.value = ''
  roleCredentialId.value = cred.id
  roleChannelId.value = cred.channelId
  const firstProfile = channel.profiles[0]
  roleProfileId.value = firstProfile.id
  roleName.value = defaultRoleName(firstProfile.title)
  roleUid.value = ''
  roleServer.value = firstProfile.serverOptions?.[0]?.value ?? ''
  roleError.value = ''
  roleDialogOpen.value = true
}

function openEditRole(cred: CredentialInfo, role: RoleInfo) {
  roleMode.value = 'edit'
  roleEditId.value = role.id
  roleCredentialId.value = cred.id
  roleChannelId.value = cred.channelId
  roleProfileId.value = role.profileId
  roleName.value = role.name
  roleUid.value = role.roleUid ?? ''
  roleServer.value = role.server ?? activeRoleProfile.value?.serverOptions?.[0]?.value ?? ''
  roleError.value = ''
  roleDialogOpen.value = true
}

function handleProfileChange(nextProfileId: string) {
  const previousProfile = activeRoleProfile.value
  roleProfileId.value = nextProfileId
  const profile = activeRoleChannel.value?.profiles.find(p => p.id === nextProfileId)
  if (roleMode.value === 'create' && profile && previousProfile && roleName.value === defaultRoleName(previousProfile.title)) {
    roleName.value = defaultRoleName(profile.title)
  }
  roleServer.value = profile?.serverOptions?.[0]?.value ?? ''
}

async function submitRole() {
  const profile = activeRoleProfile.value
  const name = roleName.value.trim()
  if (!profile) return
  if (!name) {
    roleError.value = '请填写角色称呼'
    return
  }
  if (profile.roleRequired && !roleUid.value.trim()) {
    roleError.value = '请填写角色 UID'
    return
  }
  if (profile.serverRequired && !roleServer.value.trim()) {
    roleError.value = '请选择或填写区服'
    return
  }
  roleSaving.value = true
  roleError.value = ''
  try {
    await act('community.save', {
      ...(roleMode.value === 'edit' ? { id: roleEditId.value } : { credentialId: roleCredentialId.value }),
      profileId: profile.id,
      name,
      ...(profile.roleRequired ? { roleUid: roleUid.value.trim() } : {}),
      ...(profile.serverRequired ? { server: roleServer.value.trim() } : {}),
    })
    ElMessage.success(roleMode.value === 'edit' ? '角色已更新' : '角色已添加')
    roleDialogOpen.value = false
    emit('changed')
    await loadWorkbench(true)
  } catch (cause) {
    roleError.value = errorMessage(cause)
  } finally {
    roleSaving.value = false
  }
}

async function toggleRoleEnabled(role: RoleInfo, enabled: unknown) {
  if (typeof enabled !== 'boolean') return
  const key = `toggle:${role.id}`
  if (isBusy(key)) return
  busyKeys.add(key)
  roleErrors.delete(role.id)
  try {
    await act('community.toggle', { id: role.id, value: enabled })
    role.enabled = enabled
    emit('changed')
    await loadWorkbench(true)
  } catch (cause) {
    roleErrors.set(role.id, errorMessage(cause))
  } finally {
    busyKeys.delete(key)
  }
}

async function runRoleSign(role: RoleInfo) {
  const key = `sign:${role.id}`
  if (isBusy(key)) return
  busyKeys.add(key)
  roleErrors.delete(role.id)
  try {
    const res = await act<{ status: string; message: string }>('community.run', { id: role.id })
    ElMessage.success(res.message || '已执行签到')
    emit('changed')
    await loadWorkbench(true)
  } catch (cause) {
    roleErrors.set(role.id, errorMessage(cause))
  } finally {
    busyKeys.delete(key)
  }
}

async function runAllSign() {
  const key = 'sign:all'
  if (isBusy(key)) return
  busyKeys.add(key)
  try {
    const result = await act<{ message: string; failed: number }>('community.run-all')
    if (result.failed) ElMessage.warning(result.message)
    else ElMessage.success(result.message)
    emit('changed')
    await loadWorkbench(true)
  } catch (cause) { ElMessage.error(errorMessage(cause)) }
  finally { busyKeys.delete(key) }
}

async function refreshRoleActivity(role: RoleInfo) {
  const key = `note:${role.id}`
  if (isBusy(key)) return
  busyKeys.add(key)
  roleErrors.delete(role.id)
  try {
    const res = await act<{ message: string }>('community.activity.refresh', { id: role.id })
    ElMessage.success(res.message || '便笺已刷新')
    emit('changed')
    await loadWorkbench(true)
  } catch (cause) {
    roleErrors.set(role.id, errorMessage(cause))
  } finally {
    busyKeys.delete(key)
  }
}

function openScheduleDialog(role: RoleInfo) {
  scheduleRole.value = role
  scheduleEnabled.value = Boolean(role.dailyAt)
  scheduleTime.value = role.dailyAt || '08:30'
  scheduleError.value = ''
  scheduleDialogOpen.value = true
}

async function submitSchedule() {
  if (!scheduleRole.value) return
  if (scheduleEnabled.value && !/^\d{2}:\d{2}$/.test(scheduleTime.value.trim())) {
    scheduleError.value = '请按 HH:MM 格式填写签到时间（如 08:30）'
    return
  }
  scheduleSaving.value = true
  scheduleError.value = ''
  try {
    await act('community.schedule', {
      id: scheduleRole.value.id,
      daily: scheduleEnabled.value,
      ...(scheduleEnabled.value ? { time: scheduleTime.value.trim() } : {}),
    })
    ElMessage.success(scheduleEnabled.value ? '已保存每日签到计划' : '已关闭每日自动签到')
    scheduleDialogOpen.value = false
    emit('changed')
    await loadWorkbench(true)
  } catch (cause) {
    scheduleError.value = errorMessage(cause)
  } finally {
    scheduleSaving.value = false
  }
}

async function deleteRole(role: RoleInfo) {
  try {
    await ElMessageBox.confirm(`确认删除角色「${role.name}」及其签到和便笺记录吗？`, '删除角色', {
      type: 'warning',
      confirmButtonText: '删除',
      cancelButtonText: '取消',
    })
  } catch {
    return
  }
  const key = `del-role:${role.id}`
  busyKeys.add(key)
  try {
    await act('community.remove', { id: role.id, confirmed: true })
    ElMessage.success('角色已删除')
    emit('changed')
    await loadWorkbench(true)
  } catch (cause) {
    ElMessage.error(errorMessage(cause))
  } finally {
    busyKeys.delete(key)
  }
}

// ---- User Actions ----
async function createUser() {
  const name = newUserName.value.trim()
  if (!name) {
    userError.value = '请输入用户称呼'
    return
  }
  userSaving.value = true
  userError.value = ''
  try {
    await act('community.user.save', { name })
    newUserName.value = defaultUserName
    ElMessage.success('社区用户已添加')
    await loadWorkbench(true)
  } catch (cause) {
    userError.value = errorMessage(cause)
  } finally {
    userSaving.value = false
  }
}

async function removeEmptyUser(user: UserInfo) {
  if (user.credentialCount > 0) return
  try {
    await act('community.user.remove', { id: user.id, confirmed: true })
    ElMessage.success(`已删除用户「${user.name}」`)
    await loadWorkbench(true)
  } catch (cause) {
    ElMessage.error(errorMessage(cause))
  }
}
</script>

<template>
  <section class="community-workbench" aria-label="游戏社区工作台" :aria-busy="loading && !workbench.credentials.length">
    <!-- Top Toolbar -->
    <div class="management-panel community-toolbar">
      <div class="community-filter-row">
        <div class="community-channel-pills" role="tablist" aria-label="社区平台筛选">
          <button
            type="button"
            class="channel-pill"
            :class="{ 'channel-pill-active': channelFilter === 'all' }"
            @click="channelFilter = 'all'"
          >
            全部平台
            <span class="pill-count">{{ workbench.credentials.length }}</span>
          </button>
          <button
            v-for="ch in workbench.channels"
            :key="ch.id"
            type="button"
            class="channel-pill"
            :class="{ 'channel-pill-active': channelFilter === ch.id }"
            @click="channelFilter = ch.id"
          >
            {{ ch.title }}
            <span class="pill-count">{{ workbench.credentials.filter(c => c.channelId === ch.id).length }}</span>
          </button>
        </div>

        <div class="community-toolbar-actions">
          <el-input
            v-model="keyword"
            :prefix-icon="Search"
            clearable
            aria-label="搜索凭据、用户或游戏角色"
            placeholder="搜索凭据、用户、游戏或 UID"
            class="community-search"
          />
          <el-button :icon="User" @click="userDialogOpen = true">用户管理 ({{ workbench.users.length }})</el-button>
          <el-button v-if="workbench.gachaEnabled" tag="a" href="/community/gacha">寻访记录</el-button>
          <el-button v-if="workbench.credentials.some(credential => credential.roles.some(role => role.canSign))"
            :loading="isBusy('sign:all')" @click="runAllSign">一键签到</el-button>
          <el-button type="primary" :icon="Plus" @click="openCreateCredential()">添加凭据</el-button>
        </div>
      </div>

      <div v-if="workbench.credentials.length" class="community-summary-bar">
        <span class="summary-meta">
          共 <strong>{{ workbench.credentials.length }}</strong> 组平台凭据 · <strong>{{ totalRoles }}</strong> 个绑定游戏角色
        </span>
        <div class="summary-expand-btns">
          <el-button size="small" @click="expandAll(true)">全部展开</el-button>
          <el-button size="small" @click="expandAll(false)">全部收起</el-button>
        </div>
      </div>
    </div>

    <el-alert v-if="loadError" :title="loadError" type="error" :closable="false" show-icon />

    <!-- Empty State -->
    <div v-if="!loading && !workbench.credentials.length" class="management-panel community-empty-card">
      <div class="community-empty-icon"><Collection aria-hidden="true" /></div>
      <h2>还没有添加平台凭据</h2>
      <p>
        添加平台凭据后，即可管理每日签到和实时便笺。支持角色同步的平台可一键导入已绑定角色。
      </p>
      <div class="community-empty-actions">
        <el-button type="primary" :icon="Plus" @click="openCreateCredential('miyoushe')">添加米游社凭据</el-button>
        <el-button :icon="Plus" @click="openCreateCredential('skland')">添加森空岛凭据</el-button>
        <el-button :icon="Plus" @click="openCreateCredential('cloud-genshin')">添加云原神凭据</el-button>
        <el-button :icon="Plus" @click="openCreateCredential('kuro')">添加库街区凭据</el-button>
        <el-button v-if="channelsMap.has('jiaojiaojiao')" :icon="Plus" @click="openCreateCredential('jiaojiaojiao')">添加皎皎角凭据</el-button>
        <el-button :icon="Plus" @click="openCreateCredential('taygedo')">添加塔吉多凭据</el-button>
      </div>
    </div>

    <!-- Credential Cards List -->
    <div v-else-if="filteredCredentials.length" class="credential-stack">
      <article
        v-for="cred in filteredCredentials"
        :key="cred.id"
        class="management-panel credential-card"
        :class="{ 'credential-drop-before': credentialDrop?.target === cred.id && !credentialDrop.after,
          'credential-drop-after': credentialDrop?.target === cred.id && credentialDrop.after }"
        :aria-label="`凭据 ${cred.name}`"
        @dragover="highlightCredentialDrop($event, cred.id)"
        @dragleave="leaveCredential($event, cred.id)"
        @drop="dropCredential($event, cred.id)"
      >
        <header class="credential-header">
          <div class="credential-identity">
            <button v-if="!keyword.trim() && channelFilter === 'all' && workbench.credentials.length > 1"
              type="button" class="credential-drag" :disabled="reorderingCredentials" :draggable="allowCredentialReorder"
              :aria-label="`调整 ${cred.name} 的顺序`" title="拖拽或按上下方向键排序"
              @dragstart="startCredentialDrag($event, cred.id)" @dragend="endCredentialDrag"
              @keydown.up="moveCredentialByKey($event, cred.id, -1)" @keydown.down="moveCredentialByKey($event, cred.id, 1)">
              <Rank aria-hidden="true" />
            </button>
            <button
              type="button"
              class="cred-expand-btn"
              :aria-expanded="isExpanded(cred.id)"
              :aria-label="`${isExpanded(cred.id) ? '收起' : '展开'} ${cred.name}`"
              @click="toggleExpand(cred.id)"
            >
              <ArrowRight aria-hidden="true" />
            </button>

            <div class="credential-title-group">
              <div class="credential-name-row">
                <el-tag size="small" effect="dark" class="channel-badge">{{ cred.channel }}</el-tag>
                <h2 class="credential-name">{{ cred.name }}</h2>
                <span v-if="cred.userName" class="credential-owner">
                  <User class="inline-icon" aria-hidden="true" />{{ cred.userName }}
                </span>
              </div>
              <p class="credential-sub">
                {{ cred.roles.length }} 个绑定游戏角色
              </p>
            </div>
          </div>

          <div class="credential-actions">
            <CommunityMiyousheMissions v-if="cred.channelId === 'miyoushe'" :credential-id="cred.id" :name="cred.name" />
            <el-button
              v-if="cred.supportsSync"
              size="small"
              type="primary"
              plain
              :icon="Refresh"
              :loading="isBusy(`sync:${cred.id}`)"
              @click="syncCredentialRoles(cred)"
            >
              一键同步角色
            </el-button>
            <el-button size="small" :icon="Plus" @click="openCreateRole(cred)">添加角色</el-button>
            <el-button v-if="cred.supportsQr" size="small" @click="openEditCredential(cred, 'qr')">扫码更新</el-button>
            <el-button v-if="cred.supportsSms" size="small" @click="openEditCredential(cred, 'sms')">短信更新</el-button>
            <el-button v-if="cred.supportsPassword" size="small" @click="openEditCredential(cred, 'password')">重新登录</el-button>
            <el-button size="small" :icon="Edit" @click="openEditCredential(cred)">编辑</el-button>
            <el-button
              v-if="cred.roles.length === 0"
              size="small"
              type="danger"
              plain
              :icon="Delete"
              :loading="isBusy(`del-cred:${cred.id}`)"
              @click="deleteCredential(cred)"
            >
              删除
            </el-button>
          </div>
        </header>

        <div v-if="credentialNotices.has(cred.id)" class="credential-notice">
          <el-alert
            :title="credentialNotices.get(cred.id)!.text"
            :type="credentialNotices.get(cred.id)!.tone"
            show-icon
            @close="credentialNotices.delete(cred.id)"
          />
        </div>

        <div v-show="isExpanded(cred.id)" class="credential-body">
          <div v-if="!cred.roles.length" class="credential-no-roles">
            <p>该凭据下还没有游戏角色。</p>
            <div class="no-roles-actions">
              <el-button
                v-if="cred.supportsSync"
                type="primary"
                size="small"
                :loading="isBusy(`sync:${cred.id}`)"
                @click="syncCredentialRoles(cred)"
              >
                立即自动同步角色
              </el-button>
              <el-button size="small" @click="openCreateRole(cred)">手动添加游戏角色</el-button>
            </div>
          </div>

          <div v-else class="role-grid">
            <section
              v-for="role in cred.roles"
              :key="role.id"
              class="role-card"
              :class="{ 'role-card-disabled': !role.enabled }"
              :aria-label="`角色 ${role.name}`"
            >
              <!-- Role Header -->
              <div class="role-card-header">
                <div class="role-meta">
                  <div class="role-game-row">
                    <span class="role-game-name">{{ role.game }}</span>
                    <el-tag v-if="role.serverLabel" size="small" type="info">{{ role.serverLabel }}</el-tag>
                  </div>
                  <div class="role-identity-row">
                    <strong class="role-nickname">{{ role.name }}</strong>
                    <span v-if="role.roleUid" class="role-uid">UID {{ role.roleUid }}</span>
                  </div>
                </div>
                <el-switch
                  :model-value="role.enabled"
                  :loading="isBusy(`toggle:${role.id}`)"
                  :aria-label="`启用 ${role.name}`"
                  @change="toggleRoleEnabled(role, $event)"
                />
              </div>

              <!-- Sign-in Section -->
              <div v-if="role.supportsSign !== false" class="role-section">
                <div class="role-section-head">
                  <span class="section-label">每日签到</span>
                  <div class="section-controls">
                    <el-button size="small" :icon="Clock" @click="openScheduleDialog(role)">
                      {{ role.dailyAt ? `每日 ${role.dailyAt}` : '设定时' }}
                    </el-button>
                    <el-button
                      size="small"
                      type="primary"
                      :disabled="!role.canSign || isBusy('sign:all')"
                      :loading="isBusy(`sign:${role.id}`)"
                      @click="runRoleSign(role)"
                    >
                      立即签到
                    </el-button>
                  </div>
                </div>
                <div class="sign-status-row">
                  <el-tag size="small" :type="signTagType(role.status)">
                    {{ role.status || '尚未签到' }}
                  </el-tag>
                  <span v-if="role.time" class="status-time">{{ role.time }}</span>
                  <span v-if="role.message" class="status-msg">{{ role.message }}</span>
                </div>
              </div>

              <!-- Notes / Activity Section -->
              <div v-if="role.canReadActivity" class="role-section">
                <div class="role-section-head">
                  <span class="section-label">实时便笺</span>
                  <div class="section-controls">
                    <el-tag v-if="role.activityStatus" size="small" :type="activityTagType(role.activityStatus)">
                      {{ role.activityStatus }}
                    </el-tag>
                    <el-button
                      size="small"
                      :icon="Refresh"
                      :disabled="!role.enabled"
                      :loading="isBusy(`note:${role.id}`)"
                      @click="refreshRoleActivity(role)"
                    >
                      刷新便笺
                    </el-button>
                  </div>
                </div>

                <div v-if="role.metrics.length" class="metrics-grid">
                  <div v-for="metric in role.metrics" :key="metric.label" class="metric-chip">
                    <span class="metric-label">{{ metric.label }}</span>
                    <strong class="metric-value">{{ metric.unit ? `${metric.value} ${metric.unit}` : metric.value }}</strong>
                  </div>
                </div>
                <p v-else class="note-empty">
                  {{ role.activityNote || '暂无便笺数据，点击「刷新便笺」获取最新体力与日常。' }}
                </p>
                <p v-if="role.activityTime || (role.metrics.length && role.activityNote)" class="note-foot">
                  <span v-if="role.activityTime">采集时间：{{ role.activityTime }}</span>
                  <span v-if="role.activityNote && role.metrics.length"> · {{ role.activityNote }}</span>
                </p>
              </div>

              <el-alert
                v-if="roleErrors.has(role.id)"
                :title="roleErrors.get(role.id)"
                type="error"
                :closable="true"
                show-icon
                @close="roleErrors.delete(role.id)"
              />

              <!-- Role Footer -->
              <div class="role-card-footer">
                <el-button size="small" :icon="Edit" @click="openEditRole(cred, role)">编辑角色</el-button>
                <el-button
                  size="small"
                  type="danger"
                  plain
                  :icon="Delete"
                  :loading="isBusy(`del-role:${role.id}`)"
                  @click="deleteRole(role)"
                >
                  删除
                </el-button>
              </div>
            </section>
          </div>
        </div>
      </article>
    </div>

    <div v-else-if="!loading" class="management-panel management-empty">
      没有找到匹配的凭据或游戏角色。
    </div>

    <section v-if="workbench.users.length" class="management-panel community-users" aria-labelledby="community-users-title">
      <h2 id="community-users-title">社区用户</h2>
      <el-table :data="workbench.users" class="data-table" :scrollbar-tabindex="0">
        <el-table-column prop="name" label="用户" min-width="110" />
        <el-table-column prop="credentialCount" label="凭据数量" min-width="92" />
        <el-table-column label="操作" min-width="100">
          <template #default="{ row }">
            <el-button tag="a" size="small" :href="`/community/users/${encodeURIComponent(row.id)}`">管理凭据</el-button>
          </template>
        </el-table-column>
      </el-table>
    </section>

    <!-- Credential Dialog (Create / Update / QR Login) -->
    <div
      v-if="credentialDialogOpen"
      class="community-modal-backdrop"
      @click.self="credentialDialogOpen = false; resetQrUi()"
    >
      <div
        class="community-modal"
        role="dialog"
        aria-modal="true"
        :aria-label="credentialMode === 'create' ? '添加平台凭据' : `管理凭据 · ${credName || activeCredChannel?.title || ''}`"
      >
        <header class="community-modal-header">
          <h3>{{ credentialMode === 'create' ? '添加平台凭据' : `管理凭据 · ${credName || activeCredChannel?.title || ''}` }}</h3>
          <el-button text aria-label="Close" @click="credentialDialogOpen = false; resetQrUi()">×</el-button>
        </header>
        <div class="community-modal-body dialog-stack">
          <div v-if="credentialMode === 'create'" class="dialog-field">
            <label class="dialog-label">社区平台</label>
            <el-select :model-value="credChannelId" style="width: 100%" @change="handleChannelChange">
              <el-option v-for="ch in workbench.channels" :key="ch.id" :label="ch.title" :value="ch.id" />
            </el-select>
          </div>

          <div v-if="activeCredChannel?.supportsQr || activeCredChannel?.supportsSms || activeCredChannel?.supportsPassword" class="mode-switch" role="tablist" aria-label="凭据录入方式">
            <button
              v-if="activeCredChannel.supportsQr"
              type="button"
              role="tab"
              :aria-selected="credentialTab === 'qr'"
              class="mode-switch-btn"
              :class="{ 'mode-switch-btn-active': credentialTab === 'qr' }"
              @click="credentialTab = 'qr'; resetQrUi()"
            >
              扫码登录（推荐）
            </button>
            <button
              v-if="activeCredChannel.supportsSms"
              type="button"
              role="tab"
              :aria-selected="credentialTab === 'sms'"
              class="mode-switch-btn"
              :class="{ 'mode-switch-btn-active': credentialTab === 'sms' }"
              @click="credentialTab = 'sms'; resetQrUi()"
            >
              短信登录
            </button>
            <button v-if="activeCredChannel.supportsPassword" type="button" role="tab" :aria-selected="credentialTab === 'password'"
              class="mode-switch-btn" :class="{ 'mode-switch-btn-active': credentialTab === 'password' }" @click="credentialTab = 'password'; resetQrUi()">
              账号密码登录
            </button>
            <button
              type="button"
              role="tab"
              :aria-selected="credentialTab === 'manual'"
              class="mode-switch-btn"
              :class="{ 'mode-switch-btn-active': credentialTab === 'manual' }"
              @click="credentialTab = 'manual'; resetQrUi()"
            >
              手动填写凭据
            </button>
          </div>

          <div v-if="credentialMode === 'create' && workbench.users.length" class="dialog-field">
            <label class="dialog-label">所属用户（可选）</label>
            <el-select v-model="credUserId" clearable placeholder="留空将自动创建同名用户" style="width: 100%">
              <el-option v-for="u in workbench.users" :key="u.id" :label="u.name" :value="u.id" />
            </el-select>
          </div>

          <div class="dialog-field">
            <label class="dialog-label">凭据称呼</label>
            <el-input v-model="credName" maxlength="100" placeholder="例如：日常米游社主号" :disabled="qrActive || qrStatus === 'loading'" />
          </div>

          <!-- QR Login Tab -->
          <template v-if="credentialTab === 'qr' && activeCredChannel?.supportsQr">
            <p class="dialog-hint">
              使用官方手机客户端扫码确认后，系统将自动提取并加密保存凭据，敏感 Token 不会暴露到浏览器页面。
            </p>

            <div class="qr-dialog-actions">
              <el-button
                v-if="qrStatus === 'idle' || qrStatus === 'expired' || qrStatus === 'canceled' || qrStatus === 'error'"
                type="primary"
                :icon="Refresh"
                :disabled="!credName.trim()"
                @click="startQrLogin"
              >
                {{ qrStatus === 'idle' ? '生成二维码' : '重新生成二维码' }}
              </el-button>
              <el-button v-else-if="qrStatus === 'loading'" type="primary" loading disabled>正在生成二维码…</el-button>
              <el-button v-else-if="qrActive" @click="resetQrUi">取消扫码</el-button>
            </div>

            <div v-if="qrImage || qrStatus !== 'idle'" class="qr-stage" data-mas-surface="inset" role="status" aria-live="polite">
              <div v-if="qrImage" class="qr-frame">
                <img :src="qrImage" :alt="`${activeCredChannel.title}扫码登录二维码`" class="qr-image" width="212" height="212" />
              </div>
              <p class="qr-status" :class="`qr-status-${qrStatus}`">
                <Check v-if="qrStatus === 'confirmed'" class="qr-status-icon" aria-hidden="true" />
                <Warning v-else-if="qrStatus === 'expired' || qrStatus === 'canceled' || qrStatus === 'error'" class="qr-status-icon" aria-hidden="true" />
                <span>{{ qrMessage }}</span>
              </p>
              <p v-if="qrActive" class="qr-guide">
                {{ activeCredChannel.id === 'skland' ? '请打开森空岛或鹰角通行证 App 扫一扫确认登录。' : '请打开米游社 App 扫一扫确认登录。' }}
              </p>
            </div>
          </template>

          <CommunitySmsLogin v-else-if="credentialTab === 'sms' && activeCredChannel?.supportsSms"
            :name="credName" :channel="activeCredChannel.title" :channel-id="activeCredChannel.id"
            :credential-id="credentialMode === 'edit' ? credentialEditId : undefined" :user-id="credUserId || undefined"
            @saved="saveLoginCredential" />
          <CommunityPasswordLogin v-else-if="credentialTab === 'password' && activeCredChannel?.supportsPassword"
            :name="credName" :credential-id="credentialMode === 'edit' ? credentialEditId : undefined" :user-id="credUserId || undefined"
            @saved="saveLoginCredential" />

          <!-- Manual Credential Tab -->
          <template v-else>
            <div class="dialog-field">
              <label class="dialog-label">社区凭据</label>
              <el-input
                v-model="credSecret"
                type="textarea"
                :rows="3"
                :placeholder="credentialMode === 'edit' ? '留空将保留当前已加密保存的凭据' : activeCredChannel?.credentialHint"
              />
              <p class="dialog-hint">{{ activeCredChannel?.credentialHint }}</p>
              <el-button
                v-if="activeCredChannel?.officialLoginUrl"
                tag="a"
                size="small"
                :href="activeCredChannel.officialLoginUrl"
                target="_blank"
                rel="noopener noreferrer"
              >
                打开{{ activeCredChannel.title }}官方登录页
              </el-button>
            </div>
          </template>

          <el-alert v-if="credError" :title="credError" type="error" :closable="false" show-icon />
        </div>
        <footer class="community-modal-footer">
          <el-button @click="credentialDialogOpen = false; resetQrUi()">关闭</el-button>
          <el-button
            v-if="credentialTab === 'manual'"
            type="primary"
            :loading="credSaving"
            @click="submitManualCredential"
          >
            保存凭据
          </el-button>
        </footer>
      </div>
    </div>

    <!-- Role Dialog (Create / Edit) -->
    <div v-if="roleDialogOpen" class="community-modal-backdrop" @click.self="roleDialogOpen = false">
      <div
        class="community-modal community-modal-sm"
        role="dialog"
        aria-modal="true"
        :aria-label="roleMode === 'create' ? '添加游戏角色' : '编辑游戏角色'"
      >
        <header class="community-modal-header">
          <h3>{{ roleMode === 'create' ? '添加游戏角色' : '编辑游戏角色' }}</h3>
          <el-button text aria-label="Close" @click="roleDialogOpen = false">×</el-button>
        </header>
        <div class="community-modal-body dialog-stack">
          <div v-if="roleMode === 'create' && (activeRoleChannel?.profiles.length ?? 0) > 1" class="dialog-field">
            <label class="dialog-label">选择游戏</label>
            <el-select :model-value="roleProfileId" style="width: 100%" @change="handleProfileChange">
              <el-option v-for="p in activeRoleChannel?.profiles" :key="p.id" :label="p.title" :value="p.id" />
            </el-select>
          </div>

          <div class="dialog-field">
            <label class="dialog-label">角色称呼</label>
            <el-input v-model="roleName" placeholder="例如：原神大号 / B服小号" />
          </div>

          <div v-if="activeRoleProfile?.roleRequired" class="dialog-field">
            <label class="dialog-label">角色 UID</label>
            <el-input v-model="roleUid" placeholder="请输入游戏角色 UID" />
          </div>

          <div v-if="activeRoleProfile?.serverRequired" class="dialog-field">
            <label class="dialog-label">区服</label>
            <el-select v-if="activeRoleServerOptions.length" v-model="roleServer" placeholder="请选择区服" style="width: 100%">
              <el-option v-for="opt in activeRoleServerOptions" :key="opt.value" :label="opt.label" :value="opt.value" />
            </el-select>
            <el-input v-else v-model="roleServer" :placeholder="activeRoleProfile.serverHint || '填写区服代码'" />
            <p v-if="activeRoleProfile.serverHint" class="dialog-hint">{{ activeRoleProfile.serverHint }}</p>
          </div>

          <el-alert v-if="roleError" :title="roleError" type="error" :closable="false" show-icon />
        </div>
        <footer class="community-modal-footer">
          <el-button @click="roleDialogOpen = false">取消</el-button>
          <el-button type="primary" :loading="roleSaving" @click="submitRole">保存角色</el-button>
        </footer>
      </div>
    </div>

    <!-- Schedule Dialog -->
    <div v-if="scheduleDialogOpen" class="community-modal-backdrop" @click.self="scheduleDialogOpen = false">
      <div class="community-modal community-modal-xs" role="dialog" aria-modal="true" aria-label="每日自动签到计划">
        <header class="community-modal-header">
          <h3>每日自动签到计划</h3>
          <el-button text aria-label="Close" @click="scheduleDialogOpen = false">×</el-button>
        </header>
        <div class="community-modal-body dialog-stack">
          <div class="schedule-toggle-row">
            <span>启用每日自动签到</span>
            <el-switch v-model="scheduleEnabled" />
          </div>
          <div v-if="scheduleEnabled" class="dialog-field">
            <label class="dialog-label">签到时间（北京时间 HH:MM）</label>
            <el-input v-model="scheduleTime" placeholder="08:30" />
            <p class="dialog-hint">每日自动尝试一次，后端在设定时间后启动时会自动补跑。</p>
          </div>
          <el-alert v-if="scheduleError" :title="scheduleError" type="error" :closable="false" show-icon />
        </div>
        <footer class="community-modal-footer">
          <el-button @click="scheduleDialogOpen = false">取消</el-button>
          <el-button type="primary" :loading="scheduleSaving" @click="submitSchedule">保存计划</el-button>
        </footer>
      </div>
    </div>

    <!-- User Management Dialog -->
    <div v-if="userDialogOpen" class="community-modal-backdrop" @click.self="userDialogOpen = false">
      <div class="community-modal community-modal-sm" role="dialog" aria-modal="true" aria-label="社区用户管理">
        <header class="community-modal-header">
          <h3>社区用户管理</h3>
          <el-button text aria-label="Close" @click="userDialogOpen = false">×</el-button>
        </header>
        <div class="community-modal-body dialog-stack">
          <div class="user-create-row">
            <el-input v-model="newUserName" placeholder="输入新用户称呼，例如：大号 / 小号" @keyup.enter="createUser" />
            <el-button type="primary" :loading="userSaving" @click="createUser">添加用户</el-button>
          </div>
          <el-alert v-if="userError" :title="userError" type="error" :closable="false" show-icon />
          <ul v-if="workbench.users.length" class="user-list">
            <li v-for="user in workbench.users" :key="user.id" class="user-item">
              <div>
                <strong>{{ user.name }}</strong>
                <span class="user-cred-count">{{ user.credentialCount }} 组凭据</span>
              </div>
              <el-button
                v-if="user.credentialCount === 0"
                size="small"
                type="danger"
                plain
                @click="removeEmptyUser(user)"
              >
                删除
              </el-button>
            </li>
          </ul>
          <p v-else class="dialog-hint">暂无用户，添加凭据时也会自动创建对应用户。</p>
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
.community-workbench {
  display: grid;
  gap: 16px;
}

.community-toolbar {
  display: grid;
  gap: 12px;
  padding: 14px 18px;
}

.community-users {
  display: grid;
  gap: 12px;
  padding: 14px 18px;
}

.community-users h2 {
  margin: 0;
  font-size: 16px;
}

.community-filter-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 12px;
}

.community-channel-pills {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}

.channel-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 6px 12px;
  border: 1px solid var(--mas-border);
  border-radius: 999px;
  background: var(--mas-subtle);
  color: var(--mas-text);
  font-size: 13px;
  font-weight: 500;
  cursor: pointer;
  transition: background 150ms ease, border-color 150ms ease, color 150ms ease;
}

.channel-pill:hover {
  background: var(--mas-hover);
  border-color: var(--mas-accent-border);
}

.channel-pill-active {
  background: var(--mas-selected);
  border-color: var(--mas-primary);
  color: var(--mas-primary);
  font-weight: 600;
}

.pill-count {
  font-size: 11px;
  padding: 1px 6px;
  border-radius: 999px;
  background: var(--mas-surface);
  color: var(--mas-muted);
}

.community-toolbar-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}

.community-search {
  width: clamp(200px, 24vw, 280px);
}

.community-summary-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px;
  padding-top: 10px;
  border-top: 1px solid var(--mas-border);
  font-size: 12px;
  color: var(--mas-muted);
}

.community-empty-card {
  display: grid;
  justify-items: center;
  text-align: center;
  gap: 12px;
  padding: 40px 24px;
}

.community-empty-icon {
  display: grid;
  place-items: center;
  width: 52px;
  height: 52px;
  border-radius: 14px;
  background: var(--mas-selected);
  color: var(--mas-primary);
  font-size: 24px;
}

.community-empty-card h2 {
  margin: 0;
  font-size: 18px;
}

.community-empty-card p {
  max-width: 520px;
  color: var(--mas-muted);
  font-size: 13px;
  line-height: 1.65;
}

.community-empty-actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: 10px;
  margin-top: 4px;
}

.credential-stack {
  display: grid;
  gap: 16px;
}

.credential-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 12px 16px;
  padding: 14px 18px;
  border-bottom: 1px solid var(--mas-border);
}

.credential-identity {
  display: flex;
  align-items: center;
  gap: 12px;
  min-width: 0;
}

.cred-expand-btn, .credential-drag {
  display: grid;
  place-items: center;
  flex: none;
  width: 30px;
  height: 30px;
  padding: 0;
  border: 1px solid var(--mas-border);
  border-radius: 7px;
  background: var(--mas-subtle);
  color: var(--mas-text);
  cursor: pointer;
}

.credential-drag { cursor: grab; }
.credential-drag:active { cursor: grabbing; }
.credential-drag:disabled { opacity: .5; cursor: default; }
.credential-drop-before { box-shadow: 0 -3px var(--mas-primary); }
.credential-drop-after { box-shadow: 0 3px var(--mas-primary); }

.cred-expand-btn svg {
  transition: transform 150ms ease;
}

.cred-expand-btn[aria-expanded='true'] {
  color: var(--mas-primary);
  background: var(--mas-selected);
}

.cred-expand-btn[aria-expanded='true'] svg {
  transform: rotate(90deg);
}

.credential-title-group {
  min-width: 0;
}

.credential-name-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}

.credential-name {
  margin: 0;
  font-size: 16px;
  font-weight: 650;
}

.credential-owner {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  color: var(--mas-muted);
  font-size: 12px;
}

.inline-icon {
  font-size: 13px;
}

.credential-sub {
  margin-top: 3px;
  font-size: 12px;
  color: var(--mas-muted);
}

.credential-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}

.credential-actions .el-button {
  margin-left: 0;
}

.credential-notice {
  padding: 12px 18px 0;
}

.credential-body {
  padding: 16px 18px;
  background: var(--mas-subtle);
}

.credential-no-roles {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 12px;
  padding: 12px 14px;
  border: 1px dashed var(--mas-border);
  border-radius: 10px;
  background: var(--mas-surface);
  color: var(--mas-muted);
  font-size: 13px;
}

.no-roles-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.role-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(320px, 1fr));
  gap: 14px;
}

.role-card {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 14px 16px;
  border: 1px solid var(--mas-border);
  border-radius: 11px;
  background: var(--mas-surface);
  min-width: 0;
}

.role-card-disabled {
  opacity: 0.72;
}

.role-card-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
}

.role-meta {
  min-width: 0;
  display: grid;
  gap: 4px;
}

.role-game-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}

.role-game-name {
  font-size: 12px;
  font-weight: 600;
  color: var(--mas-primary);
}

.role-identity-row {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 8px;
}

.role-nickname {
  font-size: 15px;
  font-weight: 650;
  overflow-wrap: anywhere;
}

.role-uid {
  font-size: 12px;
  color: var(--mas-muted);
}

.role-section {
  display: grid;
  gap: 8px;
  padding: 10px 12px;
  border: 1px solid var(--mas-border);
  border-radius: 9px;
  background: var(--mas-subtle);
}

.role-section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px;
}

.section-label {
  font-size: 12px;
  font-weight: 650;
  color: var(--mas-text);
}

.section-controls {
  display: flex;
  align-items: center;
  gap: 6px;
}

.section-controls .el-button {
  margin-left: 0;
}

.sign-status-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px 8px;
  font-size: 12px;
}

.status-time {
  color: var(--mas-muted);
}

.status-msg {
  color: var(--mas-secondary-text);
  overflow-wrap: anywhere;
}

.metrics-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(120px, 1fr));
  gap: 8px;
}

.metric-chip {
  display: grid;
  gap: 2px;
  padding: 7px 10px;
  border: 1px solid var(--mas-border);
  border-radius: 7px;
  background: var(--mas-surface);
}

.metric-label {
  font-size: 11px;
  color: var(--mas-muted);
}

.metric-value {
  font-size: 14px;
  font-weight: 650;
  color: var(--mas-text);
}

.note-empty,
.note-foot {
  font-size: 12px;
  color: var(--mas-muted);
  line-height: 1.5;
}

.role-card-footer {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  margin-top: auto;
  padding-top: 4px;
  border-top: 1px solid var(--mas-border);
}

.community-modal-backdrop {
  position: fixed;
  inset: 0;
  z-index: 2000;
  display: grid;
  place-items: center;
  padding: 16px;
  background: rgb(5 12 27 / 48%);
}

.community-modal {
  width: min(540px, 94vw);
  max-height: 90vh;
  display: flex;
  flex-direction: column;
  border: 1px solid var(--mas-border);
  border-radius: 13px;
  background: var(--mas-surface);
  color: var(--mas-text);
  box-shadow: 0 18px 48px rgb(5 12 27 / 28%);
  overflow: hidden;
}

.community-modal-sm { width: min(460px, 94vw); }
.community-modal-xs { width: min(400px, 94vw); }

.community-modal-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 14px 18px;
  border-bottom: 1px solid var(--mas-border);
}

.community-modal-header h3 {
  margin: 0;
  font-size: 16px;
  font-weight: 650;
}

.community-modal-body {
  padding: 16px 18px;
  overflow-y: auto;
}

.community-modal-footer {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  padding: 12px 18px;
  border-top: 1px solid var(--mas-border);
}

.mode-switch {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 4px;
  padding: 4px;
  border: 1px solid var(--mas-border);
  border-radius: 9px;
  background: var(--mas-subtle);
}

.mode-switch-btn {
  padding: 7px 12px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--mas-muted);
  font-size: 13px;
  font-weight: 500;
  cursor: pointer;
}

.mode-switch-btn-active {
  background: var(--mas-surface);
  color: var(--mas-primary);
  font-weight: 600;
  box-shadow: 0 1px 3px rgb(5 12 27 / 8%);
}

.dialog-stack {
  display: grid;
  gap: 14px;
}

.dialog-field {
  display: grid;
  gap: 6px;
}

.dialog-label {
  font-size: 13px;
  font-weight: 600;
}

.dialog-hint {
  font-size: 12px;
  color: var(--mas-muted);
  line-height: 1.55;
}

.dialog-field > .el-button {
  justify-self: start;
}

.qr-dialog-actions {
  display: flex;
  gap: 8px;
}

.qr-stage {
  display: grid;
  justify-items: center;
  gap: 10px;
  padding: 16px;
  border: 1px solid var(--mas-border);
  border-radius: 10px;
  background: var(--mas-subtle);
  text-align: center;
}

.qr-frame {
  padding: 10px;
  border-radius: 10px;
  background: #ffffff;
  border: 1px solid var(--mas-border);
}

.qr-image {
  display: block;
}

.qr-status {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 13px;
  font-weight: 600;
}

.qr-status-confirmed { color: var(--mas-success); }
.qr-status-expired,
.qr-status-canceled,
.qr-status-error { color: var(--mas-danger); }

.qr-guide {
  font-size: 12px;
  color: var(--mas-muted);
}

.schedule-toggle-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 14px;
  font-weight: 500;
}

.user-create-row {
  display: flex;
  gap: 8px;
}

.user-list {
  list-style: none;
  margin: 0;
  padding: 0;
  border: 1px solid var(--mas-border);
  border-radius: 8px;
}

.user-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 10px 12px;
  font-size: 13px;
}

.user-item + .user-item {
  border-top: 1px solid var(--mas-border);
}

.user-cred-count {
  margin-left: 8px;
  font-size: 12px;
  color: var(--mas-muted);
}

@media (max-width: 640px) {
  .community-toolbar,
  .community-users {
    padding: 12px;
  }
  .community-search {
    width: 100%;
  }
  .credential-header,
  .credential-body {
    padding: 12px;
  }
  .role-grid {
    grid-template-columns: 1fr;
  }
}
</style>
