<script setup lang="ts">
import { ArrowLeft, ArrowRight } from '@element-plus/icons-vue'
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { errorMessage, query } from '@auto-mas/plugin-sdk/web/api'
import './management.css'

type Game = { id: string; label: string }
type Event = { title: string; description: string; start: number; end: number; kind: string }
type Snapshot = { version: string; versionName: string; fetchedAt: number; stale: boolean; events: Event[] }

const days = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' })
const dateTime = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
const today = days.format(Date.now())
const month = ref(today.slice(0, 7))
const selected = ref(today)
const games = ref<Game[]>([])
const game = ref('end')
const data = ref<Snapshot>()
const loading = ref(false)
const error = ref('')
let gamesRequest: AbortController | undefined
let request: AbortController | undefined

function dateKey(date: Date) { return date.toISOString().slice(0, 10) }
function moveMonth(step: number) {
  const first = new Date(`${month.value}-01T00:00:00Z`)
  first.setUTCMonth(first.getUTCMonth() + step)
  month.value = dateKey(first).slice(0, 7)
  selected.value = month.value === today.slice(0, 7) ? today : `${month.value}-01`
}

const events = computed(() => (data.value?.events ?? []).map(event => ({ ...event, first: days.format(event.start), last: days.format(event.end) })))
const calendar = computed(() => {
  const date = new Date(`${month.value}-01T00:00:00Z`)
  date.setUTCDate(date.getUTCDate() - (date.getUTCDay() + 6) % 7)
  return Array.from({ length: 42 }, () => {
    const key = dateKey(date)
    date.setUTCDate(date.getUTCDate() + 1)
    return { key, visible: key.startsWith(month.value), label: Number(key.slice(-2)), count: events.value.filter(event => event.first <= key && event.last >= key).length }
  })
})
const selectedEvents = computed(() => events.value.filter(event => event.first <= selected.value && event.last >= selected.value))

function selectDay(key: string) {
  month.value = key.slice(0, 7)
  selected.value = key
}

async function load() {
  request?.abort()
  const current = request = new AbortController()
  loading.value = true
  error.value = ''
  data.value = undefined
  try {
    const result = await query('community.calendar.events', { game: game.value }, current.signal) as Snapshot
    if (!current.signal.aborted) data.value = result
  } catch (cause) {
    if (!current.signal.aborted) error.value = errorMessage(cause)
  } finally { if (!current.signal.aborted) loading.value = false }
}

onMounted(async () => {
  const controller = gamesRequest = new AbortController()
  try {
    const list = await query('community.calendar.games', {}, controller.signal) as Game[]
    if (controller.signal.aborted) return
    games.value = list
    await load()
  } catch (cause) { if (!controller.signal.aborted) error.value = errorMessage(cause) }
})
onBeforeUnmount(() => { gamesRequest?.abort(); request?.abort() })
watch(game, load)
</script>

<template>
  <section class="management-panel community-calendar" data-mas-surface="panel" aria-label="游戏活动日历">
    <div class="calendar-toolbar">
      <el-select v-model="game" aria-label="游戏" :disabled="!games.length">
        <el-option v-for="entry in games" :key="entry.id" :label="entry.label" :value="entry.id" />
      </el-select>
      <span v-if="data?.version">{{ data.version }} {{ data.versionName }}</span>
    </div>
    <el-alert v-if="error" :title="error" type="error" :closable="false" show-icon />
    <el-button v-if="error && games.length" size="small" @click="load">重试</el-button>
    <el-alert v-if="data?.stale" title="活动源暂不可用，显示上次缓存" type="warning" :closable="false" show-icon />
    <div class="calendar-toolbar">
      <el-button :icon="ArrowLeft" title="上个月" aria-label="上个月" @click="moveMonth(-1)" />
      <strong>{{ month }}</strong>
      <el-button :icon="ArrowRight" title="下个月" aria-label="下个月" @click="moveMonth(1)" />
      <el-button size="small" @click="selectDay(today)">今天</el-button>
    </div>
    <div class="calendar-grid" :aria-busy="loading">
      <span v-for="weekday in '一二三四五六日'" :key="weekday" class="weekday">{{ weekday }}</span>
      <button v-for="day in calendar" :key="day.key" type="button" class="calendar-day" :class="{ adjacent: !day.visible }"
        :aria-label="day.count ? `${day.key}，${day.count} 项活动` : day.key" :aria-pressed="day.key === selected" @click="selectDay(day.key)">
        <span>{{ day.label }}</span><small v-if="day.count">{{ day.count }}</small>
      </button>
    </div>
    <h3>{{ selected }} · 北京时间</h3>
    <p v-if="loading" role="status">正在读取活动…</p>
    <p v-else-if="!selectedEvents.length && !error">当天暂无活动记录。</p>
    <ul v-else-if="selectedEvents.length" class="calendar-events">
      <li v-for="event in selectedEvents" :key="`${event.title}:${event.start}:${event.end}`">
        <strong>{{ event.title }}</strong><span v-if="event.kind"> · {{ event.kind }}</span>
        <p>{{ dateTime.format(event.start) }} 至 {{ dateTime.format(event.end) }}</p>
        <p v-if="event.description">{{ event.description }}</p>
      </li>
    </ul>
    <a href="https://starrailassistant.top/reference/public-api/" target="_blank" rel="noopener noreferrer">活动数据来源 · StarRailAssistant</a>
  </section>
</template>

<style scoped>
.community-calendar { display: grid; gap: 14px; padding: 18px; }
.calendar-toolbar { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; }
.calendar-toolbar .el-select { width: min(100%, 230px); }
.calendar-toolbar .el-button + .el-button { margin-left: 0; }
.calendar-grid { display: grid; grid-template-columns: repeat(7, minmax(0, 1fr)); gap: 4px; }
.weekday { color: var(--mas-muted); text-align: center; font-size: 12px; }
.calendar-day { min-height: 36px; padding: 4px; border: 1px solid var(--mas-border); border-radius: 6px; color: var(--mas-text); background: transparent; cursor: pointer; }
.calendar-day.adjacent { color: var(--mas-muted); }
.calendar-day[aria-pressed='true'] { border-color: var(--mas-primary); background: var(--mas-selected); }
.calendar-day small { margin-left: 4px; color: var(--mas-primary); }
.calendar-events { display: grid; gap: 8px; padding: 0; margin: 0; list-style: none; }
.calendar-events li { padding: 10px; border: 1px solid var(--mas-border); border-radius: 6px; }
.calendar-events p { margin-top: 5px; color: var(--mas-muted); white-space: pre-line; }
</style>
