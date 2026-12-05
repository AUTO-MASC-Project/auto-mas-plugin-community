// Official-link formats checked against Better-MAS-Tools d6de12d, app/tools/gacha.py.
import { createHash } from 'node:crypto'
import { setTimeout as wait } from 'node:timers/promises'
import { archiveText, mihoyoArchiveRecord } from './gacha-archive.ts'
import { providerObject, readProviderJson, type ProviderContext } from './provider.ts'

const miHoYo = new Map([
  ['genshin', { biz: 'hk4e', path: '/gacha_info/api/getGachaLog', pools: [100, 200, 301, 302, 500] }],
  ['starrail', { biz: 'hkrpg', path: '/common/hkrpg_gacha_record/api/getGachaLog', pools: [1, 2, 11, 12, 21, 22] }],
  ['zzz', { biz: 'nap', path: '/common/gacha_record/api/getGachaLog', pools: [1, 2, 3, 5, 102, 103] }],
])
const endfieldHosts = ['ef-webview.hypergryph.com', 'ef-webview.gryphline.com']
const wavesHosts = ['aki-gm-resources.aki-game.com', 'aki-gm-resources-oversea.aki-game.net', 'aki-gm-resources.aki-game.net', 'gmserver-api.aki-game2.com', 'gmserver-api.aki-game2.net']
const endfieldPools = new Map([['Special', '特许寻访'], ['Joint', '辉光庆典'], ['Standard', '基础寻访'], ['Beginner', '启程寻访']]
  .map(([key, label]) => [`E_CharacterGachaPoolType_${key}`, label]))
const chinaDate = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' })

function official(source: string, hosts: string[]) {
  let url: URL
  try { url = new URL(source) } catch { throw new Error('请填写完整的官方抽卡记录链接') }
  if (url.protocol !== 'https:' || url.port || url.username || url.password || !hosts.includes(url.hostname)) {
    throw new Error('请填写支持的官方抽卡记录链接')
  }
  const parameters = new URLSearchParams(url.search)
  const hash = url.hash.split('?')[1]
  if (hash) for (const [key, value] of new URLSearchParams(hash)) parameters.set(key, value)
  return { host: url.hostname, parameters }
}

async function reply(context: ProviderContext, endpoint: URL | string, code = 'code', data?: Record<string, string>) {
  const payload = await readProviderJson(context, endpoint, data ? {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data),
  } : undefined)
  if (archiveText(payload[code]) !== '0' || payload.data == null) throw new Error('官方记录接口未返回有效数据')
  return payload.data
}

function cursorUrl(endpoint: string, parameters: URLSearchParams, fields: Record<string, string>) {
  const url = new URL(endpoint)
  url.search = parameters.toString()
  for (const [key, value] of Object.entries(fields)) url.searchParams.set(key, value)
  return url
}

async function fromMihoyo(game: string, settings: NonNullable<ReturnType<typeof miHoYo.get>>, source: string, zone: number, pages: number, context: ProviderContext) {
  const local = `public-operation-${settings.biz}.mihoyo.com`
  const overseas = `public-operation-${settings.biz}-sg.hoyoverse.com`
  const { host, parameters } = official(source, [local, overseas, 'webstatic.mihoyo.com', 'webstatic-sea.hoyoverse.com', 'gs.hoyoverse.com'])
  if (!parameters.get('authkey')) throw new Error('抽卡链接缺少 authkey，请重新复制完整链接')
  const base = new URLSearchParams({ authkey_ver: '1', sign_type: '2', lang: 'zh-cn' })
  for (const key of ['authkey', 'authkey_ver', 'sign_type', 'game_biz', 'lang', 'region', 'auth_appid', 'game_version']) {
    const value = parameters.get(key)
    if (value) base.set(key, value)
  }
  const root = `https://${host.endsWith('.hoyoverse.com') ? overseas : local}`
  const rows: unknown[] = []
  const warnings: string[] = []
  for (const pool of settings.pools) {
    const seen = new Set<string>()
    let cursor = '0'
    const path = game === 'starrail' && [21, 22].includes(pool) ? settings.path.replace('getGachaLog', 'getLdGachaLog') : settings.path
    try {
      for (let page = 1; page <= pages; page++) {
        const url = cursorUrl(root + path, base, { [game === 'zzz' ? 'real_gacha_type' : 'gacha_type']: String(pool), page: String(page), size: '20', end_id: cursor })
        const entries = providerObject(await reply(context, url, 'retcode')).list
        if (!Array.isArray(entries)) throw new Error('无效的分页记录')
        const items = entries.map(providerObject)
        rows.push(...items.map(item => mihoyoArchiveRecord(game, item, '', zone, String(pool), base.get('lang') ?? 'zh-cn')))
        if (items.length < 20) break
        cursor = archiveText(items.at(-1)?.id)
        if (!cursor || seen.has(cursor)) throw new Error('重复的分页游标')
        seen.add(cursor)
        if (page === pages) warnings.push(`卡池 ${pool} 已达分页上限`)
        else await wait(250, undefined, { signal: context.signal })
      }
    } catch { context.signal.throwIfAborted(); warnings.push(`卡池 ${pool} 读取未完成`) }
  }
  return { rows, warnings }
}

async function fromWaves(source: string, context: ProviderContext) {
  let params: Record<string, string>
  if (source.startsWith('{')) {
    let data: Record<string, unknown>
    try { data = providerObject(JSON.parse(source)) } catch { throw new Error('鸣潮记录授权 JSON 格式无效') }
    params = Object.fromEntries(['playerId', 'recordId', 'serverId', 'languageCode', 'cardPoolId'].map(key => [key, archiveText(data[key])]))
  } else {
    const { parameters } = official(source, wavesHosts)
    params = Object.fromEntries(Object.entries({ playerId: 'player_id', recordId: 'record_id', serverId: 'svr_id', languageCode: 'lang', cardPoolId: 'resources_id' })
      .map(([key, parameter]) => [key, parameters.get(parameter) || '']))
  }
  if (!params.playerId || !params.recordId || !params.serverId) throw new Error('鸣潮记录需要完整的角色、区服和授权参数')
  const host = params.serverId === '76402e5b20be2c39f095a152090afddc' ? 'gmserver-api.aki-game2.com' : 'gmserver-api.aki-game2.net'
  const rows: unknown[] = []
  const warnings: string[] = []
  for (let pool = 1; pool <= 7; pool++) {
    try {
      const entries = await reply(context, `https://${host}/gacha/record/query`, 'code', { ...params, languageCode: params.languageCode || 'zh-Hans',
        cardPoolId: params.cardPoolId || String(pool), cardPoolType: String(pool) })
      if (!Array.isArray(entries)) throw new Error('无效的鸣潮记录')
      const occurrences = new Map<string, number>()
      for (const item of entries.map(providerObject).reverse()) {
        const identity = JSON.stringify([pool, item.time, item.name, item.resourceId])
        const index = (occurrences.get(identity) ?? 0) + 1
        occurrences.set(identity, index)
        rows.push({ game: 'wuthering', playerUid: params.playerId, id: createHash('sha256').update(`${identity}:${index}`).digest('hex'),
          poolType: String(pool), name: item.name, itemId: item.resourceId, itemType: item.resourceType, rarity: item.qualityLevel, time: item.time })
      }
    } catch { context.signal.throwIfAborted(); warnings.push(`鸣潮卡池 ${pool} 读取未完成`) }
  }
  return { rows, warnings }
}

async function fromEndfield(source: string, uid: string, pages: number, context: ProviderContext) {
  const { host, parameters } = official(source, endfieldHosts)
  const token = parameters.get('u8_token') || parameters.get('token')
  const server = parameters.get('server') || parameters.get('server_id') || (host === endfieldHosts[0] ? '1' : '')
  if (!token || !server || !/^\d{1,32}$/u.test(uid)) throw new Error('终末地需要官方授权链接、角色 UID 和区服')
  const base = new URLSearchParams({ token, server_id: server, lang: parameters.get('lang') || 'zh-cn' })
  const root = `https://${host}/api/record`
  const rows: unknown[] = []
  const warnings: string[] = []
  let characterPools = endfieldPools
  try {
    const meta = providerObject(await reply(context, cursorUrl(`${root}/char/meta`, base, {})))
    const tabs = Array.isArray(meta.tabs) ? meta.tabs.slice(0, 25).map(providerObject).map(tab => archiveText(tab.poolType)).filter(pool => /^[\w-]{1,100}$/u.test(pool)) : []
    if (!tabs.length) throw new Error('角色池列表为空')
    characterPools = new Map(tabs.map(pool => [pool, endfieldPools.get(pool) ?? pool]))
  } catch { context.signal.throwIfAborted(); warnings.push('终末地角色卡池列表读取未完成，已尝试已知卡池') }
  const groups: { id: string; label: string; type: 'char' | 'weapon' }[] = [...characterPools].map(([id, label]) => ({ id, label, type: 'char' }))
  try {
    const weapons = await reply(context, cursorUrl(`${root}/weapon/pool`, base, {}))
    if (!Array.isArray(weapons)) throw new Error('无效的武器池列表')
    for (const weapon of weapons.slice(0, 100).map(providerObject)) {
      const id = archiveText(weapon.poolId)
      if (/^[\w-]{1,100}$/u.test(id)) groups.push({ id, label: archiveText(weapon.poolName) || '武器池', type: 'weapon' })
    }
  } catch { context.signal.throwIfAborted(); warnings.push('终末地武器卡池列表读取未完成') }
  for (const { id, label, type } of groups) {
    const seen = new Set<string>()
    let cursor = ''
    try {
      for (let page = 1; page <= pages; page++) {
        const query = { [type === 'char' ? 'pool_type' : 'pool_id']: id, ...(cursor ? { seq_id: cursor } : {}) }
        const data = providerObject(await reply(context, cursorUrl(`${root}/${type}`, base, query)))
        if (!Array.isArray(data.list)) throw new Error('无效的终末地记录')
        const entries = data.list.map(providerObject)
        for (const entry of entries) {
          const stamp = Number(entry.gachaTs)
          if (!Number.isFinite(stamp) || stamp <= 0) throw new Error('无效的寻访时间')
          rows.push({ game: 'endfield', playerUid: uid, id: archiveText(entry.seqId) || `${stamp}:${archiveText(entry.pos)}`,
            poolType: id, poolName: archiveText(entry.poolName) || label, name: entry.charName || entry.weaponName, itemId: entry.charId || entry.weaponId,
            itemType: type === 'weapon' ? '武器' : '角色', rarity: entry.rarity, isFree: entry.isFree === true,
            time: chinaDate.format(stamp > 10_000_000_000 ? stamp : stamp * 1000) })
        }
        if (!data.hasMore) break
        cursor = archiveText(entries.at(-1)?.seqId)
        if (!cursor || seen.has(cursor)) throw new Error('重复的寻访分页游标')
        seen.add(cursor)
        if (page === pages) warnings.push(`${label}已达分页上限`)
        else await wait(250, undefined, { signal: context.signal })
      }
    } catch { context.signal.throwIfAborted(); warnings.push(`终末地${label}读取未完成`) }
  }
  return { rows, warnings }
}

export async function fetchGachaLink(game: string, source: string, uid: string, zone: number, pages: number, context: ProviderContext) {
  if (!source || source.length > 16_384) throw new Error('请填写完整的官方抽卡记录链接')
  const settings = miHoYo.get(game)
  if (settings) return fromMihoyo(game, settings, source, zone, pages, context)
  if (game === 'wuthering') return fromWaves(source, context)
  if (game === 'endfield') return fromEndfield(source, uid, pages, context)
  throw new Error('请选择支持官方链接的游戏')
}
