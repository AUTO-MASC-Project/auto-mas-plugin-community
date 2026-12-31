<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { ElDialog, ElMessageBox } from 'element-plus'
import 'element-plus/es/components/dialog/style/css'
import { act, errorMessage, query } from '@auto-mas/plugin-sdk/web/api'
import './management.css'

type Option = { id: string; label: string }
type Records = { uids: string[]; pools: Option[]; pageSize: number; total: number;
  rows: { id: string; name: string; poolType: string; poolName: string; playerUid: string; rarity: number; time: string; kind: string }[] }
type Outcome = { added: number; read: number; removed?: number; warnings?: string[] }
const empty = (): Records => ({ uids: [], pools: [], rows: [], pageSize: 40, total: 0 })
const games = ref<Option[]>([])
const game = ref('genshin')
const uid = ref('')
const pool = ref('')
const page = ref(1)
const data = ref(empty())
const source = ref('')
const linkUid = ref('')
const timezone = ref(8)
const loading = ref(false)
const busy = ref(false)
const notice = ref('')
const error = ref('')
const warnings = ref<string[]>([])
const upload = ref<HTMLInputElement>()
const heyboxOpen = ref(false)
const heyboxId = ref('')
const heyboxUid = ref('')
const heyboxPayload = ref('')
const officialLinkSupported = computed(() => game.value !== 'arknights')
let loadRequest: AbortController | undefined
let gamesRequest: AbortController | undefined
let disposed = false

async function load() {
  loadRequest?.abort()
  const request = loadRequest = new AbortController()
  loading.value = true
  try {
    const result = await query('community.archive.list', { game: game.value, uid: uid.value, pool: pool.value, page: page.value }, request.signal) as Records
    if (!request.signal.aborted) data.value = result
  } catch (cause) { if (!request.signal.aborted) error.value = errorMessage(cause) }
  finally { if (!request.signal.aborted) loading.value = false }
}

async function mutate(action: 'import' | 'fetch' | 'heybox' | 'heybox-revoke', input: Record<string, unknown>) {
  if (busy.value) return
  busy.value = true
  notice.value = ''
  error.value = ''
  warnings.value = []
  try {
    const result = await act(`community.archive.${action}`, { game: game.value, ...input }) as Outcome
    if (disposed) return
    notice.value = action === 'heybox-revoke' ? `已撤销 ${result.removed ?? 0} 条小黑盒补录`
      : `已读取 ${result.read} 条，新增 ${result.added} 条`
    warnings.value = result.warnings ?? []
    if (action === 'fetch') source.value = ''
    if (action === 'heybox') heyboxOpen.value = false
    page.value = 1
    await load()
  } catch (cause) { if (!disposed) error.value = errorMessage(cause) }
  finally { busy.value = false }
}

function openHeybox() {
  heyboxUid.value = uid.value
  heyboxOpen.value = true
}

async function revokeHeybox() {
  const playerUid = uid.value
  if (!playerUid) return
  try {
    await ElMessageBox.confirm('将删除所选角色的小黑盒四星占位和五星补名。官方记录与六星记录会保留。', '撤销小黑盒补录',
      { type: 'warning', confirmButtonText: '撤销', cancelButtonText: '取消' })
  } catch { return }
  await mutate('heybox-revoke', { uid: playerUid })
}

async function importFile(event: Event) {
  const target = event.target as HTMLInputElement
  const file = target.files?.[0]
  target.value = ''
  if (!file || busy.value) return
  if (file.size > 8 * 1024 * 1024) {
    error.value = '文件过大，请拆分成 8 MB 以内的 JSON 文件。'
    return
  }
  try { await mutate('import', { payload: await file.text() }) }
  catch { error.value = '无法读取此抽卡文件。' }
}

async function exportFile() {
  if (busy.value) return
  busy.value = true
  try {
    const result = await query('community.archive.export', { game: game.value, uid: uid.value })
    if (disposed) return
    const url = URL.createObjectURL(new Blob([JSON.stringify(result, null, 2)], { type: 'application/json' }))
    const link = document.createElement('a')
    link.href = url
    link.download = `${game.value}-gacha.json`
    link.click()
    window.setTimeout(() => URL.revokeObjectURL(url), 1000)
  } catch (cause) { if (!disposed) error.value = errorMessage(cause) }
  finally { busy.value = false }
}

onMounted(async () => {
  const request = gamesRequest = new AbortController()
  try {
    const found = await query('community.archive.games', {}, request.signal) as Option[]
    if (!request.signal.aborted) games.value = found
  } catch (cause) { if (!request.signal.aborted) error.value = errorMessage(cause) }
  if (!request.signal.aborted) await load()
})
watch(game, () => { uid.value = ''; pool.value = ''; source.value = ''; linkUid.value = ''; notice.value = ''; warnings.value = []; error.value = ''; data.value = empty() })
watch(uid, () => { pool.value = '' })
watch([game, uid, pool], () => { page.value = 1 })
watch([game, uid, pool, page], load, { flush: 'post' })
onBeforeUnmount(() => { disposed = true; loadRequest?.abort(); gamesRequest?.abort() })
</script>

<template>
  <section class="management-panel community-archives" data-mas-surface="panel" aria-label="抽卡档案">
    <div class="archive-actions">
      <el-select v-model="game" aria-label="游戏" :disabled="busy">
        <el-option v-for="item in games" :key="item.id" :label="item.label" :value="item.id" />
      </el-select>
      <el-button class="archive-export" :disabled="busy || !data.total" @click="exportFile">导出 BMASC JSON</el-button>
    </div>
    <fieldset class="archive-import">
      <legend>导入记录</legend>
      <div v-if="officialLinkSupported" class="archive-link">
        <el-input v-model="source" type="password" aria-label="官方抽卡记录链接" placeholder="粘贴官方抽卡记录链接" :disabled="busy" />
        <el-input v-if="game === 'endfield'" v-model="linkUid" aria-label="终末地角色 UID" placeholder="终末地角色 UID" :disabled="busy" />
        <label v-if="['genshin', 'starrail', 'zzz'].includes(game)" class="archive-zone">时区 UTC
          <el-input-number v-model="timezone" :min="-12" :max="14" controls-position="right" aria-label="记录时区 UTC 偏移" :disabled="busy" />
        </label>
        <el-button type="primary" :loading="busy" :disabled="!source.trim() || (game === 'endfield' && !linkUid.trim())"
          @click="mutate('fetch', { source: source.trim(), uid: linkUid.trim(), timezone })">读取官方记录</el-button>
      </div>
      <div class="archive-actions">
        <span v-if="officialLinkSupported" class="archive-or">也可以从文件导入</span>
        <input ref="upload" type="file" accept=".json,application/json" hidden @change="importFile">
        <el-button :disabled="busy" @click="upload?.click()">导入抽卡 JSON</el-button>
        <el-button v-if="game === 'endfield'" :disabled="busy" @click="openHeybox">小黑盒补录</el-button>
        <el-button v-if="game === 'endfield' && uid" :disabled="busy" @click="revokeHeybox">撤销补录</el-button>
      </div>
    </fieldset>
    <el-alert v-if="error" :title="error" type="error" :closable="false" show-icon />
    <p v-if="notice" role="status">{{ notice }}</p>
    <ul v-if="warnings.length" class="archive-warnings"><li v-for="warning in warnings" :key="warning">{{ warning }}</li></ul>
    <div class="archive-actions">
      <el-select v-model="uid" aria-label="角色 UID" clearable placeholder="全部角色" :disabled="busy">
        <el-option v-for="item in data.uids" :key="item" :label="item" :value="item" />
      </el-select>
      <el-select v-model="pool" aria-label="卡池" clearable placeholder="全部卡池" :disabled="busy">
        <el-option v-for="item in data.pools" :key="item.id" :label="item.label" :value="item.id" />
      </el-select>
      <span>{{ data.total }} 条记录</span>
    </div>
    <el-table :data="data.rows" :empty-text="loading ? '正在读取…' : '暂无抽卡记录'" row-key="id">
      <el-table-column label="物品" min-width="125">
        <template #default="{ row }">
          {{ row.name }}
          <el-tag v-if="row.kind.startsWith('heybox')" size="small" effect="plain">
            {{ row.kind === 'heybox' ? '小黑盒六星' : row.kind === 'heybox_sr' ? '补名' : '占位' }}
          </el-tag>
        </template>
      </el-table-column>
      <el-table-column prop="rarity" label="星级" width="75" />
      <el-table-column label="卡池" min-width="120"><template #default="{ row }">{{ row.poolName || row.poolType }}</template></el-table-column>
      <el-table-column prop="playerUid" label="角色 UID" min-width="110" />
      <el-table-column prop="time" label="抽卡时间" min-width="168" />
    </el-table>
    <div v-if="data.total > data.pageSize" class="archive-actions">
      <el-button :disabled="page === 1 || loading" @click="page--">上一页</el-button><span>{{ page }}</span>
      <el-button :disabled="page * data.pageSize >= data.total || loading" @click="page++">下一页</el-button>
    </div>
    <ElDialog v-model="heyboxOpen" title="终末地小黑盒补录" width="min(580px, 94vw)" append-to-body
      :close-on-click-modal="false" :show-close="!busy" :close-on-press-escape="!busy" @closed="heyboxPayload = ''">
      <div class="heybox-form">
        <p>先在小黑盒更新抽卡分析，然后粘贴浏览器网络面板里 overview 请求的响应。补录会标记四星占位和五星补名。</p>
        <el-input v-model="heyboxId" aria-label="小黑盒 ID" placeholder="小黑盒 ID" :disabled="busy" />
        <el-button v-if="/^\d{4,12}$/.test(heyboxId)" tag="a" :href="`https://www.xiaoheihe.cn/game/endfield/card_statistic?user_id=${heyboxId}`"
          target="_blank" rel="noopener noreferrer">打开小黑盒抽卡分析</el-button>
        <el-input v-model="heyboxUid" aria-label="终末地角色 UID" placeholder="终末地角色 UID" :disabled="busy" />
        <el-input v-model="heyboxPayload" type="textarea" :rows="6" aria-label="小黑盒 overview 响应" placeholder="粘贴 overview JSON" :disabled="busy" />
        <el-alert v-if="error" :title="error" type="error" :closable="false" show-icon />
      </div>
      <template #footer>
        <el-button :disabled="busy" @click="heyboxOpen = false">取消</el-button>
        <el-button type="primary" :loading="busy" :disabled="!/^\d{4,12}$/.test(heyboxId) || !/^\d{1,32}$/.test(heyboxUid) || !heyboxPayload.trim()"
          @click="mutate('heybox', { boxId: heyboxId, uid: heyboxUid, payload: heyboxPayload })">导入补录</el-button>
      </template>
    </ElDialog>
  </section>
</template>

<style scoped>
.community-archives { display: grid; gap: 12px; padding: 18px; }
.archive-actions, .archive-link { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.archive-actions .el-button + .el-button { margin-left: 0; }
.archive-actions .el-select { width: min(100%, 185px); }
.archive-link .el-input { width: auto; flex: 1 1 190px; }
.archive-export { margin-left: auto; }
.archive-import { display: grid; gap: 10px; min-width: 0; margin: 0; padding: 10px 14px 14px; border: 1px solid var(--mas-border); border-radius: 10px; }
.archive-import legend { padding: 0 4px; font-size: 13px; font-weight: 600; }
.archive-zone { display: inline-flex; align-items: center; gap: 6px; color: var(--mas-muted); font-size: 12px; white-space: nowrap; }
.archive-zone .el-input-number { width: 92px; }
.archive-or { color: var(--mas-muted); font-size: 12px; }
.archive-warnings { margin: 0; color: var(--mas-muted); }
.heybox-form { display: grid; gap: 10px; }
.heybox-form > .el-button { justify-self: start; }
</style>
