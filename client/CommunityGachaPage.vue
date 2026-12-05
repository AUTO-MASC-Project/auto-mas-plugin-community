<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { act, errorMessage, query, type Page } from '@auto-mas/plugin-sdk/web/api'
import './management.css'

type Role = { id: string; label: string; enabled: boolean }
type RecordRow = { id: string; pool: string; time: number; character: string; rarity: number }
type GachaRecords = { total: number; pools: { id: string; title: string }[]; rows: RecordRow[]; pageSize: number }
type SyncResult = { added: number; read: number; warnings: string[] }

const props = defineProps<{ page: Page; refresh: number }>()
const emit = defineEmits<{ changed: [] }>()
const roles = ref<Role[]>([])
const roleId = ref('')
const role = computed(() => roles.value.find(item => item.id === roleId.value))
const pool = ref('')
const pageNumber = ref(1)
const data = ref<GachaRecords>({ total: 0, pools: [], rows: [], pageSize: 30 })
const syncing = ref(false)
const querying = ref(false)
const error = ref('')
const summary = ref('')
const warnings = ref<string[]>([])
const clock = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'short', timeStyle: 'medium', timeZone: 'Asia/Shanghai', hourCycle: 'h23' })
let rowsRequest: AbortController | undefined
let rolesRequest: AbortController | undefined
let disposed = false

async function loadRoles() {
  rolesRequest?.abort()
  const request = rolesRequest = new AbortController()
  try {
    const found = await query('community.gacha.roles', {}, request.signal) as Role[]
    if (!request.signal.aborted) {
      roles.value = found
      if (!found.some(item => item.id === roleId.value)) roleId.value = found.find(item => item.enabled)?.id ?? found[0]?.id ?? ''
    }
  } catch (cause) { if (!request.signal.aborted) error.value = errorMessage(cause) }
}

async function loadRecords() {
  rowsRequest?.abort()
  if (!roleId.value) {
    data.value = { total: 0, pools: [], rows: [], pageSize: 30 }
    querying.value = false
    return
  }
  const request = rowsRequest = new AbortController()
  querying.value = true
  try {
    const found = await query('community.gacha.records', { id: roleId.value, pool: pool.value, page: pageNumber.value }, request.signal) as GachaRecords
    if (!request.signal.aborted) data.value = found
  } catch (cause) { if (!request.signal.aborted) error.value = errorMessage(cause) }
  finally { if (!request.signal.aborted) querying.value = false }
}

async function sync() {
  if (syncing.value || !role.value?.enabled) return
  const id = roleId.value
  syncing.value = true
  error.value = ''
  summary.value = ''
  warnings.value = []
  try {
    const result = await act('community.gacha.sync', { id }) as SyncResult
    if (disposed || roleId.value !== id) return
    summary.value = `已读取 ${result.read} 条，新增 ${result.added} 条`
    warnings.value = result.warnings
    pageNumber.value = 1
    await loadRecords()
    emit('changed')
  } catch (cause) { if (!disposed && roleId.value === id) error.value = errorMessage(cause) }
  finally { syncing.value = false }
}

watch(roleId, () => {
  data.value = { total: 0, pools: [], rows: [], pageSize: 30 }
  pool.value = ''
  pageNumber.value = 1
  error.value = ''
  summary.value = ''
  warnings.value = []
})
watch(pool, () => { pageNumber.value = 1 })
watch([roleId, pool, pageNumber], () => void loadRecords(), { flush: 'post' })
watch(() => props.refresh, () => { void loadRoles(); void loadRecords() })
onMounted(loadRoles)
onBeforeUnmount(() => { disposed = true; rolesRequest?.abort(); rowsRequest?.abort() })
</script>

<template>
  <section class="management-panel gacha-panel" aria-label="明日方舟寻访记录">
    <el-alert v-if="error" :title="error" type="error" :closable="false" show-icon />
    <div v-if="roles.length" class="gacha-controls">
      <label>
        <span>明日方舟角色</span>
        <el-select v-model="roleId" :disabled="syncing" aria-label="明日方舟角色">
          <el-option v-for="item in roles" :key="item.id" :label="item.label" :value="item.id" />
        </el-select>
      </label>
      <label>
        <span>卡池</span>
        <el-select v-model="pool" aria-label="寻访卡池">
          <el-option label="全部卡池" value="" />
          <el-option v-for="item in data.pools" :key="item.id" :label="item.title" :value="item.id" />
        </el-select>
      </label>
      <el-button type="primary" :loading="syncing" :disabled="!role?.enabled" @click="sync">获取寻访记录</el-button>
    </div>
    <p v-else-if="!error">先在游戏社区用森空岛凭据绑定明日方舟角色。</p>
    <div v-if="summary || warnings.length" role="status">
      <p v-if="summary">{{ summary }}</p>
      <ul v-if="warnings.length"><li v-for="warning in warnings" :key="warning">{{ warning }}</li></ul>
    </div>
    <template v-if="role">
      <el-table v-loading="querying" :data="data.rows" row-key="id" empty-text="暂无寻访记录">
        <el-table-column label="时间（北京时间）" min-width="165"><template #default="{ row }">{{ clock.format(row.time) }}</template></el-table-column>
        <el-table-column label="卡池" prop="pool" min-width="160" />
        <el-table-column label="干员" prop="character" min-width="120" />
        <el-table-column label="星级" prop="rarity" width="80" />
      </el-table>
      <el-pagination v-if="data.total > data.pageSize" v-model:current-page="pageNumber" :page-size="data.pageSize" :total="data.total" layout="prev, pager, next" />
    </template>
  </section>
</template>

<style scoped>
.gacha-panel { display: grid; gap: 16px; padding: 20px; }
.gacha-panel p { margin: 0; }
.gacha-controls { display: flex; flex-wrap: wrap; align-items: end; gap: 12px; }
.gacha-controls label { display: grid; gap: 6px; width: min(240px, 100%); }
</style>
