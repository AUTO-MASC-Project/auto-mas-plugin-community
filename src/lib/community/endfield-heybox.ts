import { createHash } from 'node:crypto'
import type { ArchiveRecord } from './gacha-archive.ts'
import { providerObject } from './provider.ts'

// Reconstruction and overlap rules: Better-MAS-Tools app/tools/gacha_heybox.py (AGPL-3.0-or-later).
export const heyboxDerivedPrefix = 'heybox:'
const limit = 200_000
const charPools = ['special', 'joint', 'standard', 'beginner'] as const
type Draw = { name: string; id: string; time: number; rawTime: number; index: number; diff: number; sr: Record<string, unknown>[] }
type Event = { time: number; name: string; id?: string; rarity: number; kind: 'heybox' | 'heybox_sr' | 'heybox_fill'; isFree?: boolean }
type Official = { name: string; time: number; rarity: number; seq: bigint; isFree: boolean }

const text = (input: unknown) => typeof input === 'string' ? input.trim() : typeof input === 'number' && Number.isSafeInteger(input) ? String(input) : ''
const objects = (input: unknown) => Array.isArray(input) ? input.map(providerObject) : []
const digits = (input: unknown) => /^\d{1,25}$/.test(text(input)) ? BigInt(text(input)) : 0n
const gift = (row: Record<string, unknown>) => Boolean(row.is_free_potential || row.is_free_weapon_or_box)
const nameKey = (name: string) => name.trim().replace(/\s+/g, ' ').toLowerCase()
const seconds = (value: number) => value > 100_000_000_000 ? Math.floor(value / 1000) : value
const filler = (time: number): Event => ({ time, name: '小黑盒占位', rarity: 4, kind: 'heybox_fill' })

function number(value: unknown, missing = 0) {
  if (value === undefined || value === null || value === '') return missing
  const number = /^\d{1,16}$/.test(text(value)) ? Number(value) : NaN
  if (!Number.isSafeInteger(number) || number < 0) throw new Error('小黑盒数据包含无效的数量或时间')
  return number
}

function moment(value: string, zone = 8) {
  const normalized = value.replaceAll('/', '-').replace(' ', 'T')
  const iso = normalized.length === 16 ? `${normalized}:00` : normalized
  const milliseconds = Date.parse(`${iso}Z`)
  return Number.isFinite(milliseconds) ? Math.floor(milliseconds / 1000) - zone * 3600 : 0
}

function draw(row: Record<string, unknown>): Draw {
  const id = text(row.id)
  const index = number(id.split('_')[2])
  const rawTime = number(row.timestamp)
  if (index > 9 || rawTime <= 0 || seconds(rawTime) > 4_102_444_800) throw new Error('小黑盒记录的时间或十连位置无效')
  return { id, index, name: text(row.name), rawTime, time: seconds(rawTime), diff: number(row.diff), sr: objects(row.sr_list) }
}

function spread(size: number, after?: number, before?: number) {
  const whole = Math.ceil(size / 10)
  const stamps: number[] = []
  for (let i = 0; i < whole; i++) {
    let stamp: number
    if (after !== undefined && before !== undefined) {
      stamp = before - after <= 1 ? after : Math.min(before - 1, after + Math.max(1, Math.floor((before - after) * (i + 1) / (whole + 1))))
    } else stamp = before !== undefined ? before - 60 * (whole - i) : (after ?? 0) + 60 * (i + 1)
    stamps.push(...Array(i ? 10 : size - (whole - 1) * 10).fill(stamp))
  }
  return stamps
}

function six(entry: Draw, isFree = false): Event {
  return { time: entry.time, id: entry.id, name: entry.name, rarity: 6, kind: 'heybox', isFree }
}

function segment(events: Event[], size: number, weapon: boolean, entry?: Draw, prev?: Draw, includeEntry = true, before?: number) {
  const carry = prev && (weapon || prev.index > 0) ? 9 - prev.index : 0
  const tail = Math.min(size, carry)
  const head = Math.min(entry?.index ?? 0, size - tail)
  const stamps: number[] = entry && prev && entry.time === prev.time ? Array(size).fill(entry.time)
    : [...Array(tail).fill(prev?.time), ...spread(size - tail - head, prev?.time, entry?.time ?? before), ...Array(head).fill(entry?.time)]
  const names: string[] = []
  for (const row of entry?.sr ?? []) {
    const name = text(row.name)
    const count = Math.min(size - names.length, number(row.count))
    if (name) for (let i = 0; i < count; i++) names.push(name)
    if (names.length === size) break
  }
  for (let i = 0; i < stamps.length; i++) {
    events.push(names[i] ? { time: stamps[i], name: names[i], rarity: 5, kind: 'heybox_sr' } : filler(stamps[i]))
  }
  if (entry && includeEntry) events.push(six(entry))
}

const drawKey = (row: { name: string; time: number }) => JSON.stringify([row.name, row.time])

function poolEvents(pool: Record<string, unknown>, known: Official[], weapon: boolean, budget: number, accountStart: number) {
  const entries = objects(pool.records).filter(row => text(row.name) && !gift(row)).map(draw)
    .sort((left, right) => left.rawTime - right.rawTime || left.index - right.index)
  const free = objects(pool.free_records).filter(row => row.is_free && !gift(row)).map(draw)
  const pity = number(pool.current_pity)
  const total = number(pool.total_count)
  if (entries.some(row => row.diff < 1) || entries.reduce((sum, row) => sum + row.diff, pity) !== total) {
    throw new Error('小黑盒的六星间隔与总抽数不符，请先在小黑盒更新')
  }
  if (total + free.length * 10 > budget) throw new Error('单次小黑盒补录超过 20 万条')
  const paid = known.filter(row => !row.isFree).sort((a, b) => a.time - b.time || (a.seq < b.seq ? -1 : a.seq === b.seq ? 0 : 1))
  const first = paid[0]
  const events: Event[] = []
  let prev: Draw | undefined
  for (const entry of entries) {
    if (first && entry.time >= first.time) break
    segment(events, entry.diff - 1, weapon, entry, prev)
    prev = entry
  }

  if (!first) {
    const opened = seconds(number(providerObject(pool.pool_info).start_time)) || accountStart
    if (prev) segment(events, pity, weapon, undefined, prev)
    else if (pity && !opened) return { events: [], skip: '缺少六星记录及卡池开放时间' }
    else if (pity) for (const time of spread(pity, opened)) events.push(filler(time))
  } else if (prev || total > paid.length) {
    const overlap = entries.filter(row => row.time >= first.time)
    const knownSix = paid.filter(row => row.rarity === 6)
    const theirs = overlap.map(drawKey).sort()
    const ours = knownSix.map(drawKey).sort()
    if (ours.length !== theirs.length || ours.some((key, i) => theirs[i] !== key)) {
      throw new Error('小黑盒的六星记录与已有官方记录不一致，请先更新数据')
    }
    const target = overlap[0]
    const existing = target ? paid.findIndex(row => row.rarity === 6 && drawKey(row) === drawKey(target)) + 1 : paid.length
    const missing = (target?.diff ?? pity) - existing
    if (missing < 0) throw new Error('小黑盒的数据早于已有官方记录，请先更新数据')
    if (missing) segment(events, missing, weapon, target, prev, false, first.time)
    const last = entries.at(-1)
    if (last && overlap.length) {
      const tail = pity - paid.filter(row => row.time > last.time).length
      if (tail > 0) segment(events, tail, weapon, undefined, last)
    }
  }
  const firstKnown = known.reduce((value, row) => Math.min(value, row.time), Infinity)
  if (!known.some(row => row.isFree)) {
    for (const entry of free.filter(row => row.time < firstKnown)) {
      const rows = Array.from({ length: 10 }, () => ({ ...filler(entry.time), isFree: true }))
      if (entry.name) rows[Math.max(1, Math.min(10, entry.diff || 10)) - 1] = { ...six(entry, true), isFree: true }
      events.push(...rows)
    }
  }
  return { events }
}

export function prepareHeybox(payload: string, boxId: string, uid: string, official: ArchiveRecord[]) {
  if (!/^\d{4,12}$/.test(boxId) || !/^\d{1,32}$/.test(uid)) throw new Error('请填写有效的小黑盒 ID 和终末地角色 UID')
  if (Buffer.byteLength(payload) > 8 * 1024 * 1024) throw new Error('小黑盒响应超过 8 MB')
  let envelope: Record<string, unknown>
  try { envelope = providerObject(JSON.parse(payload)) } catch { throw new Error('请粘贴小黑盒抽卡分析页的 overview JSON') }
  const result = providerObject(envelope.result)
  if (envelope.status !== 'ok' || !Array.isArray(result.gacha_record) || result.is_bind === false) throw new Error('请在小黑盒更新抽卡分析后粘贴 overview 响应')
  if (text(providerObject(result.user_info).uid) !== uid) throw new Error('响应里的角色 UID 与填写的 UID 不一致')
  const accountStart = moment(text(providerObject(result.statistic_info).count_time))
  const warnings = new Set<string>()
  const records: ArchiveRecord[] = []
  const used = new Set<string>()
  const slots = new Map<string, number>()
  const latest = providerObject(result.gacha_type_latest_seq_id)
  const officialPools = new Map<string, ArchiveRecord[]>()
  for (const row of official) {
    const pool = officialPools.get(row.poolType)
    if (pool) pool.push(row)
    else officialPools.set(row.poolType, [row])
  }
  for (const category of objects(result.gacha_record)) {
    const weapon = category.gacha_type === 'weapon'
    for (const pool of objects(category.pool_records)) {
      const poolId = text(pool.pool_id)
      const poolName = (text(pool.pool_name) || poolId).slice(0, 180)
      const lower = poolId.toLowerCase()
      const charPool = charPools.find(item => lower.startsWith(item))
      const matches = [...officialPools].filter(([, rows]) => rows.some(row => nameKey(row.poolName) === nameKey(poolName)))
      if ([...objects(pool.records), ...objects(pool.free_records)].some(row => (row.name || row.is_free) && !text(row.id).startsWith(`${uid}_`))) {
        throw new Error('小黑盒数据包含其他角色的记录，未导入任何改动')
      }
      if (!/^[\w-]{1,100}$/.test(poolId) || (weapon ? !/^(?:wepon|weapon)/.test(lower) : !charPool)) {
        warnings.add(`未导入「${poolName}」，该卡池类型暂不支持`)
        continue
      }
      const short = charPool ? charPool[0].toUpperCase() + charPool.slice(1) : ''
      const canonical = `E_CharacterGachaPoolType_${short}`
      const poolType = weapon ? matches.length === 1 ? matches[0][0] : poolId : officialPools.has(short) ? short : canonical
      if (weapon && matches.length !== 1) warnings.add(`「${poolName}」无法按名称对应官方卡池，补录记录单独显示`)
      const allKnown = officialPools.get(poolType) ?? []
      const snapshot = digits(latest[weapon ? 'weapon' : canonical])
      const known = allKnown.map(row => ({ name: row.name, time: moment(row.time, row.timezone), rarity: row.rarity, seq: digits(row.id), isFree: row.isFree }))
        .filter(row => !snapshot || !row.seq || row.seq <= snapshot)
      if (allKnown.length && !known.length) {
        warnings.add(`未导入「${poolName}」，小黑盒快照早于已有官方记录`)
        continue
      }
      const { events, skip } = poolEvents(pool, known, weapon, limit - records.length, accountStart)
      if (skip) warnings.add(`未导入「${poolName}」，${skip}`)
      for (const event of events) {
        const key = JSON.stringify([poolId, event.time, event.kind, event.name])
        const slot = slots.get(key) ?? 0
        slots.set(key, slot + 1)
        const suffix = event.kind === 'heybox_sr' ? `:sr:${createHash('sha256').update(event.name).digest('hex').slice(0, 16)}` : ''
        const id = event.id || `${heyboxDerivedPrefix}${boxId}:${poolId}:${event.time}:${slot}${suffix}`
        const unique = `${poolType}:${id}`
        if (used.has(unique)) throw new Error('小黑盒数据包含重复的抽卡标识')
        used.add(unique)
        const time = new Date((Math.max(0, event.time) + 8 * 3600) * 1000).toISOString().slice(0, 19).replace('T', ' ')
        records.push({ game: 'endfield', playerUid: uid, id, poolType, poolName, time, name: event.name, rarity: event.rarity, timezone: 8,
          isFree: event.isFree === true, itemId: '', itemType: weapon ? '武器' : '角色', lang: 'zh-cn', kind: event.kind })
      }
    }
  }
  return { records, warnings: [...warnings] }
}
