import { ProviderError, providerObject, readProviderJson, type ProviderContext } from './provider.ts'
import type { MasDatabase } from '@auto-mas/plugin-sdk/server/database'

// Public JSON feeds documented at https://starrailassistant.top/reference/public-api/.
const feeds = new Map([
  ['end', '明日方舟：终末地'], ['ak', '明日方舟'], ['ys', '原神'], ['sr', '崩坏：星穹铁道'], ['zzz', '绝区零'],
  ['ww', '鸣潮'], ['nte', '异环'], ['xtlr', '星塔旅人'], ['infinitynikki', '无限暖暖'],
])
const collection = 'community-calendar'
const ttl = 30 * 60_000
const staleTtl = 24 * 60 * 60_000
const retryDelay = 60_000
const name = (input: unknown, limit: number) => typeof input === 'string' ? input.trim().slice(0, limit) : ''

function moment(input: unknown) {
  const value = name(input, 40)
  if (!/^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})?)?$/u.test(value)) return undefined
  const normalized = value.length === 10 ? `${value}T00:00:00+08:00`
    : /(?:Z|[+-]\d{2}:\d{2})$/u.test(value) ? value : `${value}+08:00`
  const result = Date.parse(normalized.replace(' ', 'T'))
  return Number.isFinite(result) ? result : undefined
}

type CalendarEvent = { title: string; description: string; kind: string; start: number; end: number }
type Snapshot = { id: string; fetchedAt: number; version: string; versionName: string; events: CalendarEvent[] }

declare module '@auto-mas/plugin-sdk/server/database' {
  interface MasTables { 'community-calendar': Snapshot }
}

function parse(id: string, payload: Record<string, unknown>, fetchedAt: number): Snapshot {
  if (!Array.isArray(payload.activities)) throw new ProviderError('活动源未返回有效的活动列表')
  const events = payload.activities.slice(0, 400).map(providerObject).flatMap(item => {
    const title = name(item.name, 150)
    const start = moment(item.startTime)
    const end = moment(item.endTime)
    if (!title || start === undefined || end === undefined || start > end) return []
    return [{ title, start, end, description: name(item.description, 1200), kind: name(item.kind, 60) }]
  })
  if (payload.activities.length && !events.length) throw new ProviderError('活动源未返回可识别的活动时间')
  events.sort((left, right) => left.start - right.start || left.end - right.end)
  return { id, fetchedAt, version: name(payload.version, 24), versionName: name(payload.versionName, 96), events }
}

export class CommunityCalendar {
  private readonly database: MasDatabase
  private readonly context: () => ProviderContext
  private readonly pending = new Map<string, Promise<Snapshot>>()
  private readonly failures = new Map<string, number>()

  constructor(database: MasDatabase, context: () => ProviderContext) {
    this.database = database
    this.context = context
  }

  games() { return [...feeds].map(([id, label]) => ({ id, label })) }

  async get(id: string) {
    if (!feeds.has(id)) throw new Error('此游戏尚未提供活动日历')
    const context = this.context()
    const now = context.now.getTime()
    const cached = await this.database.get(collection, id)
    if (cached && cached.fetchedAt + ttl > now) return { ...cached, stale: false }
    if ((this.failures.get(id) ?? 0) > now) return this.afterFailure(now, cached)
    let pending = this.pending.get(id)
    if (!pending) {
      pending = this.load(id, context)
      this.pending.set(id, pending)
    }
    try { return { ...await pending, stale: false } }
    catch {
      context.signal.throwIfAborted()
      this.failures.set(id, now + retryDelay)
      return this.afterFailure(now, cached)
    } finally {
      if (this.pending.get(id) === pending) this.pending.delete(id)
    }
  }

  private afterFailure(now: number, cached?: Snapshot) {
    if (cached && cached.fetchedAt + staleTtl > now) return { ...cached, stale: true }
    throw new Error('暂时无法读取活动日历，请稍后重试')
  }

  private async load(id: string, context: ProviderContext) {
    const data = await readProviderJson(context, `https://starrailassistant.top/api/v1/activity/${id}.json`, { headers: { Accept: 'application/json' } })
    context.signal.throwIfAborted()
    return this.database.put(collection, parse(id, data, this.context().now.getTime()))
  }

  settle() { return Promise.allSettled(this.pending.values()) }
}
