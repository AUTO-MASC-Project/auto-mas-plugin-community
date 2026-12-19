import { createHash } from 'node:crypto'
import type { MasDatabase } from '@auto-mas/plugin-sdk/server/database'
import { heyboxDerivedPrefix, prepareHeybox } from './endfield-heybox.ts'
import { providerObject } from './provider.ts'

export const archiveGames = new Map([
  ['arknights', '明日方舟'], ['endfield', '明日方舟：终末地'], ['genshin', '原神'],
  ['starrail', '崩坏：星穹铁道'], ['zzz', '绝区零'], ['wuthering', '鸣潮'],
])
const mihoyoGames = { hk4e: 'genshin', hkrpg: 'starrail', nap: 'zzz' } as const
const collection = 'community-gacha-archive'
const maxRows = 200_000
const pageSize = 40

export type ArchiveRecord = { game: string; playerUid: string; id: string; poolType: string; poolName: string; name: string;
  itemId: string; itemType: string; rarity: number; time: string; timezone: number; lang: string; isFree: boolean; kind: string }
type StoredRecord = Omit<ArchiveRecord, 'id'> & { id: string; drawId: string; timestamp: number }

declare module '@auto-mas/plugin-sdk/server/database' {
  interface MasTables { 'community-gacha-archive': StoredRecord }
}

export const archiveText = (value: unknown) => typeof value === 'string' ? value.trim() : typeof value === 'number' && Number.isSafeInteger(value) ? String(value) : ''

function timestamp(time: string, zone: number) {
  if (!/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}$/u.test(time) || !Number.isInteger(zone) || zone < -12 || zone > 14) return NaN
  const local = time.replace(' ', 'T')
  const utc = Date.parse(`${local}Z`)
  if (!Number.isFinite(utc) || new Date(utc).toISOString().slice(0, 19) !== local) return NaN
  return utc - zone * 3_600_000
}

function checked(value: unknown): ArchiveRecord {
  const row = providerObject(value)
  const game = archiveText(row.game)
  const playerUid = archiveText(row.playerUid)
  const id = archiveText(row.id)
  const poolType = archiveText(row.poolType)
  const itemId = archiveText(row.itemId).slice(0, 100)
  const name = archiveText(row.name) || itemId
  const rarity = Number(row.rarity)
  const time = archiveText(row.time)
  const timezone = Number(row.timezone ?? 8)
  if (!archiveGames.has(game) || !playerUid || playerUid.length > 120 || !id || id.length > 200 || !poolType || poolType.length > 120 ||
    !name || name.length > 180 || !Number.isInteger(rarity) || rarity < 1 || rarity > 6 || !Number.isFinite(timestamp(time, timezone))) {
    throw new Error('抽卡记录缺少有效的账号、卡池、星级或时间')
  }
  return { game, playerUid, id, poolType, name, itemId, rarity, time, timezone, poolName: archiveText(row.poolName).slice(0, 180),
    itemType: archiveText(row.itemType).slice(0, 80), lang: archiveText(row.lang).slice(0, 20) || 'zh-cn',
    isFree: row.isFree === true, kind: archiveText(row.kind).slice(0, 60) }
}

export function mihoyoArchiveRecord(game: string, item: Record<string, unknown>, uid = '', timezone: unknown = 8, pool = '', lang = 'zh-cn') {
  return { game, playerUid: archiveText(item.uid) || uid, id: item.id, poolType: item.gacha_type ?? item.real_gacha_type ?? pool,
    name: item.name, itemId: item.item_id, itemType: item.item_type, rarity: item.rank_type, time: item.time, timezone, lang: item.lang ?? lang }
}

function importFormat(payload: string, game: string) {
  if (Buffer.byteLength(payload) > 8 * 1024 * 1024) throw new Error('抽卡文件超过 8 MB，请拆分后导入')
  let data: Record<string, unknown>
  try { data = providerObject(JSON.parse(payload)) } catch { throw new Error('请提供有效的抽卡 JSON 文件') }
  const rows: unknown[] = []
  if (Array.isArray(data.records)) return data.records
  for (const [key, selected] of Object.entries(mihoyoGames)) {
    const archives = data[key]
    if (!Array.isArray(archives)) continue
    for (const archive of archives.map(providerObject)) {
      if (!Array.isArray(archive.list)) throw new Error('抽卡归档缺少记录列表')
      for (const item of archive.list.map(providerObject)) rows.push(mihoyoArchiveRecord(selected, item, archiveText(archive.uid), archive.timezone))
    }
  }
  if (rows.length) return rows
  if (Object.values(mihoyoGames).some(value => value === game) && Array.isArray(data.list)) {
    const info = providerObject(data.info)
    return data.list.map(item => mihoyoArchiveRecord(game, providerObject(item), archiveText(info.uid), info.region_time_zone, '', archiveText(info.lang)))
  }
  throw new Error('请导入 BMASC、Starward 或 UIGF 抽卡记录')
}

export class GachaArchive {
  private readonly database: MasDatabase
  constructor(database: MasDatabase) { this.database = database }

  import(payload: string, game: string) {
    return this.merge(importFormat(payload, game))
  }

  async importHeybox(payload: string, boxId: string, uid: string) {
    const official = (await this.export('endfield', uid)).records.filter(row => !row.kind.startsWith('heybox') && !row.id.startsWith(heyboxDerivedPrefix))
    const { records, warnings } = prepareHeybox(payload, boxId, uid, official)
    const pools = new Set(records.map(row => row.poolType))
    return { ...await this.write(records, row => this.isHeyboxDerived(row, uid) && pools.has(row.poolType)), warnings }
  }

  async revokeHeybox(uid: string) {
    if (!/^\d{1,32}$/.test(uid)) throw new Error('请选择需要撤销的终末地角色')
    return this.write([], row => this.isHeyboxDerived(row, uid))
  }

  private isHeyboxDerived(row: StoredRecord, uid: string) {
    return row.game === 'endfield' && row.playerUid === uid && row.drawId.startsWith(heyboxDerivedPrefix)
  }

  merge(rows: unknown[]) { return this.write(rows) }

  private async write(rows: unknown[], replace?: (row: StoredRecord) => boolean) {
    if (rows.length > maxRows) throw new Error('抽卡记录超过 20 万条')
    const normalized = new Map<string, StoredRecord>()
    for (const value of rows) {
      const { id: drawId, ...row } = checked(value)
      const id = createHash('sha256').update(JSON.stringify([row.game, row.playerUid, row.poolType, drawId])).digest('hex')
      normalized.set(id, { ...row, id, drawId, timestamp: timestamp(row.time, row.timezone) })
    }
    return this.database.transaction(async tx => {
      const all = await tx.list(collection)
      const existing = new Set(all.map(row => row.id))
      const replaced = replace ? all.filter(replace) : []
      const added = [...normalized.keys()].filter(id => !existing.has(id)).length
      const removed = replaced.filter(row => !normalized.has(row.id)).length
      if (existing.size + added - removed > maxRows) throw new Error('抽卡记录超过 20 万条')
      for (const row of replaced) if (!normalized.has(row.id)) await tx.remove(collection, row.id)
      for (const row of normalized.values()) await tx.put(collection, row)
      return { added, read: rows.length, removed }
    })
  }

  private async rows(game: string) {
    if (!archiveGames.has(game)) throw new Error('请选择支持的游戏')
    return this.database.list(collection, { where: { game } })
  }

  async list(game: string, uid: string, pool: string, page: number) {
    const rows = await this.rows(game)
    const uids = [...new Set(rows.map(row => row.playerUid))].sort()
    const playerRows = uid ? rows.filter(row => row.playerUid === uid) : rows
    const pools = [...new Map(playerRows.map(row => [row.poolType, row.poolName || row.poolType]))].map(([id, label]) => ({ id, label }))
    const filtered = pool ? playerRows.filter(row => row.poolType === pool) : playerRows
    filtered.sort((left, right) => right.timestamp - left.timestamp || right.drawId.localeCompare(left.drawId, 'en', { numeric: true }))
    const offset = Math.max(0, page - 1) * pageSize
    return { uids, pools, total: filtered.length, pageSize,
      rows: filtered.slice(offset, offset + pageSize).map(({ drawId, ...row }) => ({ ...row, id: row.id })) }
  }

  async export(game: string, uid: string) {
    const records = (await this.rows(game)).filter(row => !uid || row.playerUid === uid).map(({ drawId, timestamp, ...row }) => ({ ...row, id: drawId }))
    return { format: 'BMASC', records }
  }
}
