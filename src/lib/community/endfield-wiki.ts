// AKEData table layout checked against Better-MAS-Tools d6de12d, app/tools/akedata_client.py.
import type { MasDatabase } from '@auto-mas/plugin-sdk/server/database'
import { endfieldAliases } from './endfield-aliases.ts'
import { providerObject, readProviderJson, type ProviderContext } from './provider.ts'

const origin = 'https://data.akedata.wiki'
const tableLimit = 24 * 1024 * 1024
const collection = 'community-endfield-wiki'
const categories = new Map([['character', '干员'], ['weapon', '武器'], ['equipment', '装备套装'], ['dungeon', '关卡'], ['enemy', '敌人']])
const tables = ['I18nTextTable_CN', 'CharacterTable', 'CharGrowthTable', 'WeaponBasicTable', 'WeaponUpgradeTemplateTable', 'ItemTable',
  'EquipSuitTable', 'DungeonTable', 'EnemyTemplateDisplayInfoTable', 'EnemyAbilityDescTable', 'SkillPatchTable'] as const
type Row = { id: string; kind: string; title: string; description: string; aliases: string[]; details: { label: string; value: string }[] }
type Snapshot = { id: 'latest'; version: string; fetchedAt: number; rows: Row[] }

declare module '@auto-mas/plugin-sdk/server/database' {
  interface MasTables { 'community-endfield-wiki': Snapshot }
}
type Table = Record<string, unknown>

function scalar(input: unknown) {
  return typeof input === 'string' ? input.trim() : typeof input === 'number' && Number.isFinite(input) ? String(input) : ''
}

const rowsOf = (input: unknown) => Array.isArray(input) ? input.map(providerObject) : []
const normalized = (input: string) => input.toLowerCase().normalize('NFKC').replace(/[\s\p{P}\p{S}]+/gu, '')

function decodeTable(input: string) {
  // Localized text IDs are 64-bit numbers. Use the original JSON token for IDs above JS's safe integer range.
  const parse = JSON.parse as (source: string, reviver: (key: string, value: unknown, token?: { source?: string }) => unknown) => unknown
  return parse(input, (_key, value, token) => typeof value === 'number' && Number.isInteger(value) && !Number.isSafeInteger(value)
    && token?.source && /^-?\d+$/u.test(token.source) ? token.source : value)
}

function build(version: string, fetchedAt: number, data: Record<(typeof tables)[number], Table>): Snapshot {
  const rows: Row[] = []
  const text = (value: unknown) => {
    const translation = providerObject(value)
    const result = scalar(data.I18nTextTable_CN[scalar(translation.id)]) || scalar(translation.text) || scalar(value)
    return result.replace(/<[^<>]*>/gu, '').trim().slice(0, 1800)
  }
  const askill = (key: unknown, level?: number) => {
    const bundle = rowsOf(providerObject(data.SkillPatchTable[scalar(key)]).SkillPatchDataBundle)
    const rank = bundle[level === undefined ? bundle.length - 1 : Math.max(0, Math.min(bundle.length - 1, level - 1))]
    if (!rank) return
    const name = text(rank.skillName ?? bundle[0]?.skillName)
    let description = text(rank.description)
    const values = new Map(rowsOf(rank.blackboard).map(item => [scalar(item.key).toLowerCase(), scalar(item.value)]))
    description = description.replace(/\{\s*(\w+)([^{}]*)\}/gu, (placeholder, key: string, format: string) => {
      const value = values.get(key.toLowerCase())
      if (!value) return placeholder
      return /%/u.test(format) && Number.isFinite(Number(value)) ? `${Math.round(Number(value) * 10000) / 100}%` : value
    })
    return name && description ? { label: name, value: description } : undefined
  }

  const detail = (label: string, value: string | number) => ({ label, value: scalar(value) })
  const add = (kind: string, key: string, title: string, description: string, aliases: string[], details: ({ label: string; value: string } | undefined)[]) => {
    if (title) rows.push({ id: `${kind}:${key}`, kind, title, description, aliases: aliases.filter(Boolean),
      details: details.filter((item): item is NonNullable<typeof item> => !!item?.value).slice(0, 30) })
  }

  for (const [id, raw] of Object.entries(data.CharacterTable)) {
    const row = providerObject(raw)
    const name = text(row.name)
    const alias = Object.hasOwn(endfieldAliases.operators, name) ? endfieldAliases.operators[name] : undefined
    const growth = providerObject(data.CharGrowthTable[id])
    const skills = Object.values(providerObject(growth.skillGroupMap)).flatMap(value => {
      const group = providerObject(value)
      const ids = Array.isArray(group.skillIdList) ? group.skillIdList : []
      return ids.map(key => askill(key)).filter(Boolean).slice(0, 3)
    })
    add('character', id, name, text(row.description ?? row.desc), [text(row.engName), ...(alias?.aliases ?? [])],
      [detail('稀有度', scalar(row.rarity)), detail('推荐武器', alias?.weapon ?? ''), ...skills])
  }
  for (const [id, raw] of Object.entries(data.WeaponBasicTable)) {
    const row = providerObject(raw)
    const item = providerObject(data.ItemTable[id])
    const name = text(item.name)
    const alias = Object.hasOwn(endfieldAliases.weapons, name) ? endfieldAliases.weapons[name] : []
    const upgrades = rowsOf(providerObject(data.WeaponUpgradeTemplateTable[scalar(row.levelTemplateId)]).list)
    const attack = Math.max(0, ...upgrades.map(entry => Number(entry.baseAtk)).filter(Number.isFinite))
    const keys = Array.isArray(row.weaponSkillList) ? row.weaponSkillList : []
    add('weapon', id, name, text(item.decoDesc), [text(row.engName), ...alias],
      [detail('稀有度', scalar(row.rarity)), detail('最大基础攻击', attack || ''), ...keys.map(key => askill(key))])
  }
  for (const [id, raw] of Object.entries(data.EquipSuitTable)) {
    const row = providerObject(raw)
    const rule = rowsOf(row.list)[0] ?? {}
    const keys = Array.isArray(row.equipList) ? row.equipList : []
    const pieces = keys.map(key => text(providerObject(data.ItemTable[scalar(key)]).name)).filter(Boolean)
    add('equipment', id, text(rule.suitName), '', [], [detail('套装装备', pieces.join('、')),
      askill(rule.skillID, Math.max(1, Number(rule.skillLv) || 1))])
  }
  for (const [id, raw] of Object.entries(data.DungeonTable)) {
    const row = providerObject(raw)
    const name = text(row.dungeonName)
    add('dungeon', id, name, text(row.featureDesc), [name.split('·')[0]], [detail('难度', text(row.dungeonLevelDesc)),
      detail('推荐等级', Number(row.recommendLv) || ''), detail('敌人类型数', Array.isArray(row.enemyIds) ? new Set(row.enemyIds).size : '')])
  }
  for (const [id, raw] of Object.entries(data.EnemyTemplateDisplayInfoTable)) {
    const row = providerObject(raw)
    const keys = Array.isArray(row.abilityDescIds) ? row.abilityDescIds : []
    add('enemy', id, text(row.name), text(row.description), [], keys.map(key => detail('特性', text(providerObject(data.EnemyAbilityDescTable[scalar(key)]).description))))
  }
  if ([...categories.keys()].some(kind => !rows.some(row => row.kind === kind))) throw new Error('终末地资料表不完整，已保留原有索引')
  rows.sort((left, right) => left.title.localeCompare(right.title, 'zh-CN'))
  return { id: 'latest', version, fetchedAt, rows }
}

function near(left: string, right: string) {
  if (left.length < 2 || Math.abs(left.length - right.length) > 1) return false
  let a = 0, b = 0, differences = 0
  while (a < left.length && b < right.length) {
    if (left[a] === right[b]) { a++; b++; continue }
    if (++differences > 1) return false
    if (left.length >= right.length) a++
    if (right.length >= left.length) b++
  }
  return differences + (left.length - a) + (right.length - b) <= 1
}

export class EndfieldWiki {
  private readonly database: MasDatabase
  private readonly context: () => ProviderContext
  private pending?: Promise<Snapshot>

  constructor(database: MasDatabase, context: () => ProviderContext) { this.database = database; this.context = context }

  async status() {
    const snapshot = await this.database.get(collection, 'latest')
    return { ready: !!snapshot, version: snapshot?.version, fetchedAt: snapshot?.fetchedAt,
      categories: [...categories].map(([id, label]) => ({ id, label, count: snapshot?.rows.filter(row => row.kind === id).length ?? 0 })) }
  }

  async search(query: string, kind: string, page: number) {
    const term = normalized(query).slice(0, 100)
    const rows = (await this.database.get(collection, 'latest'))?.rows ?? []
    const found = rows.filter(row => !kind || row.kind === kind).map(row => {
      const keys = [row.title, ...row.aliases, row.id.split(':')[1]].map(normalized)
      const score = !term || keys.includes(term) ? 0 : keys.some(name => name.startsWith(term)) ? 1
        : keys.some(name => name.includes(term)) ? 2 : keys.some(name => near(term, name)) ? 3 : 4
      return { row, score }
    }).filter(item => item.score < 4).sort((left, right) => left.score - right.score)
    return { total: found.length, pageSize: 30, rows: found.slice((page - 1) * 30, page * 30).map(({ row }) => row) }
  }

  async sync() {
    const pending = this.pending ??= this.load()
    try { await pending; return await this.status() }
    finally { if (this.pending === pending) this.pending = undefined }
  }

  private async load() {
    const context = this.context()
    const manifest = await readProviderJson(context, `${origin}/manifest.json`, { headers: { 'cache-control': 'no-cache' } })
    const versions = rowsOf(manifest.versions)
    const version = versions.find(item => item.id === manifest.latest) ?? versions[0]
    const id = scalar(version?.id)
    const path = scalar(version?.tableCfgPath)
    if (!id || !/^public\/[\w.-]+\/[\w.-]+\/TableCfg$/u.test(path)) throw new Error('终末地数据源版本清单无效')
    const existing = await this.database.get(collection, 'latest')
    if (existing?.version === id) return existing
    const result: Partial<Record<(typeof tables)[number], Table>> = {}
    for (let index = 0; index < tables.length; index += 3) {
      await Promise.all(tables.slice(index, index + 3).map(async table => {
        result[table] = await readProviderJson(context, `${origin}/${path}/${table}.json`, {}, tableLimit, decodeTable)
      }))
    }
    context.signal.throwIfAborted()
    return this.database.put(collection, build(id, this.context().now.getTime(), result as Record<(typeof tables)[number], Table>))
  }

  settle() { return this.pending?.then(() => undefined, () => undefined) }
}
