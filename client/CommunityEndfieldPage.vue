<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { act, errorMessage, query } from '@auto-mas/plugin-sdk/web/api'
import './management.css'

type Entry = { id: string; kind: string; title: string; description: string; details: { label: string; value: string }[] }
type Status = { ready: boolean; version?: string; fetchedAt?: number; categories: { id: string; label: string; count: number }[] }
type Result = { total: number; pageSize: number; rows: Entry[] }
const status = ref<Status>()
const result = ref<Result>({ total: 0, pageSize: 30, rows: [] })
const search = ref('')
const keyword = ref('')
const kind = ref('')
const page = ref(1)
const selected = ref<Entry>()
const error = ref('')
const syncing = ref(false)
const loading = ref(false)
const categoryNames = computed(() => new Map(status.value?.categories.map(item => [item.id, item.label])))
let request: AbortController | undefined
let statusRequest: AbortController | undefined
let disposed = false

async function load() {
  if (!status.value?.ready) return
  request?.abort()
  const controller = request = new AbortController()
  loading.value = true
  try {
    const data = await query('community.endfield.search', { query: keyword.value, kind: kind.value, page: page.value }, controller.signal) as Result
    if (controller.signal.aborted) return
    result.value = data
    selected.value = data.rows.find(row => row.id === selected.value?.id) ?? data.rows[0]
  } catch (cause) { if (!controller.signal.aborted) error.value = errorMessage(cause) }
  finally { if (!controller.signal.aborted) loading.value = false }
}

async function sync() {
  if (syncing.value) return
  syncing.value = true
  error.value = ''
  try {
    const current = await act('community.endfield.sync') as Status
    if (disposed) return
    status.value = current
    await load()
  } catch (cause) { if (!disposed) error.value = errorMessage(cause) }
  finally { syncing.value = false }
}

function submit() { keyword.value = search.value.trim(); page.value = 1 }
watch(kind, () => { page.value = 1 })
watch([keyword, kind, page], load, { flush: 'post' })
onMounted(async () => {
  const controller = statusRequest = new AbortController()
  try {
    const current = await query('community.endfield.status', {}, controller.signal) as Status
    if (!controller.signal.aborted) {
      status.value = current
      await load()
    }
  } catch (cause) { if (!controller.signal.aborted) error.value = errorMessage(cause) }
})
onBeforeUnmount(() => { disposed = true; request?.abort(); statusRequest?.abort() })
</script>

<template>
  <section class="management-panel wiki-page" data-mas-surface="panel" aria-label="终末地资料库">
    <div class="wiki-toolbar">
      <el-button type="primary" :loading="syncing" @click="sync">同步资料</el-button>
      <span v-if="status?.version">数据版本 {{ status.version }}</span>
      <a href="https://www.akedata.wiki/" target="_blank" rel="noopener noreferrer">数据来源 · AKEData</a>
    </div>
    <el-alert v-if="error" :title="error" type="error" :closable="false" show-icon />
    <div v-if="status?.ready" class="wiki-toolbar">
      <el-input v-model="search" clearable aria-label="资料关键词" placeholder="名称、昵称或简称" @keyup.enter="submit" @clear="submit" />
      <el-select v-model="kind" clearable placeholder="全部分类" aria-label="分类">
        <el-option v-for="item in status.categories" :key="item.id" :label="`${item.label} (${item.count})`" :value="item.id" />
      </el-select>
      <el-button @click="submit">查询</el-button><span>{{ result.total }} 条</span>
    </div>
    <p v-else-if="status && !syncing">同步后可以在本机查询干员、武器、装备套装、关卡和敌人。</p>
    <div v-if="status?.ready" class="wiki-results" :aria-busy="loading">
      <ul v-if="result.rows.length" aria-label="检索结果">
        <li v-for="entry in result.rows" :key="entry.id">
          <button type="button" :aria-pressed="selected?.id === entry.id" @click="selected = entry">
            {{ entry.title }}<small>{{ categoryNames.get(entry.kind) }}</small>
          </button>
        </li>
      </ul>
      <p v-else-if="loading" role="status">正在查询…</p>
      <p v-else>没有匹配的条目。</p>
      <article v-if="selected" class="wiki-card">
        <h3>{{ selected.title }}</h3>
        <p v-if="selected.description">{{ selected.description }}</p>
        <dl v-if="selected.details.length">
          <template v-for="(detail, index) in selected.details" :key="index">
            <dt>{{ detail.label }}</dt><dd>{{ detail.value }}</dd>
          </template>
        </dl>
      </article>
    </div>
    <div v-if="result.total > result.pageSize" class="wiki-toolbar">
      <el-button :disabled="page === 1 || loading" @click="page--">上一页</el-button><span>{{ page }}</span>
      <el-button :disabled="page * result.pageSize >= result.total || loading" @click="page++">下一页</el-button>
    </div>
  </section>
</template>

<style scoped>
.wiki-page { display: grid; gap: 14px; padding: 18px; }
.wiki-toolbar { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; }
.wiki-toolbar .el-button + .el-button { margin-left: 0; }
.wiki-toolbar .el-input { width: min(100%, 260px); }
.wiki-toolbar .el-select { width: min(100%, 165px); }
.wiki-results { display: grid; grid-template-columns: minmax(160px, 1fr) minmax(0, 2fr); gap: 14px; align-items: start; }
.wiki-results ul { display: grid; gap: 4px; padding: 0; margin: 0; list-style: none; }
.wiki-results li button { display: flex; align-items: center; gap: 8px; justify-content: space-between; width: 100%; padding: 8px; border: 1px solid var(--mas-border); border-radius: 6px; color: var(--mas-text); background: transparent; text-align: left; cursor: pointer; }
.wiki-results li button[aria-pressed='true'] { border-color: var(--mas-primary); background: var(--mas-selected); }
.wiki-results li small { color: var(--mas-muted); white-space: nowrap; }
.wiki-card { padding: 14px; border: 1px solid var(--mas-border); border-radius: 8px; }
.wiki-card p { margin-top: 10px; white-space: pre-line; }
.wiki-card dt { font-weight: 650; }
.wiki-card dd { margin: 5px 0 12px; color: var(--mas-muted); white-space: pre-line; }
@media (max-width: 720px) { .wiki-results { grid-template-columns: 1fr; } }
</style>
