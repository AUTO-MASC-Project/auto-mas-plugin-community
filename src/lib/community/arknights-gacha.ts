// Protocol compatibility reference: AceDroidX/arknights-gacha-export (API.md, Arknights section).
import { createHash } from 'node:crypto'
import type { DatabaseTransaction, MasDatabase } from '@auto-mas/plugin-sdk/server/database'
import { ProviderError, providerObject, readProviderJson, readProviderJsonWithHeaders, type ProviderContext } from './provider.ts'

const accountOrigin = 'https://as.hypergryph.com'
const bindingOrigin = 'https://binding-api-account-prod.hypergryph.com'
const gameOrigin = 'https://ak.hypergryph.com'
const recordsTable = 'community-arknights-gacha'
const cursors = 'community-gacha-cursors'
const pageSize = 30
const maxPagesPerCategory = 40
type Role = { id: string; roleUid: string; server?: string }
type Character = { id: string; roleId: string; roleUid: string; category: string; pool: string; poolId: string;
  time: number; position: number; character: string; rarity: number }
type Cursor = { id: string; time: number; position: number }

declare module '@auto-mas/plugin-sdk/server/database' {
  interface MasTables {
    'community-arknights-gacha': Character
    /** Where an interrupted category read continues. The id is `<role>:<role UID>:<category>`. */
    'community-gacha-cursors': Cursor
  }
}

const field = (input: unknown) => typeof input === 'string' || typeof input === 'number' ? String(input).trim() : ''
const headerToken = /^[\x21-\x7e]{1,4096}$/u

function expectSuccess(reply: Record<string, unknown>) {
  if (['UN_LOGIN', 'MissingCookie'].includes(field(reply.reason))) throw new ProviderError('明日方舟用户中心授权失效，请重新绑定森空岛凭据', 'unavailable')
  const code = field(reply.code ?? reply.status)
  if (code === '401' || code === '403') throw new ProviderError('明日方舟用户中心授权失效，请重新绑定森空岛凭据', 'unavailable')
  if (code !== '0') throw new ProviderError('明日方舟用户中心拒绝请求，请在官网核对账号状态')
  return reply.data
}

function json(data: unknown): RequestInit {
  return { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data) }
}

function signedAccountToken(secret: string) {
  try {
    const token = field(providerObject(JSON.parse(secret)).oauthToken)
    if (headerToken.test(token)) return token
  } catch { /* The stored credential can be an older manually entered value. */ }
  throw new ProviderError('该森空岛凭据缺少鹰角账号授权，请在社区凭据中重新扫码', 'unavailable')
}

function userCenterCookie(headers: Headers) {
  return headers.getSetCookie().map(value => value.split(';', 1)[0])
    .find(value => /^ak-user-center=[\x21-\x7e]{1,4096}$/u.test(value))
}

async function roleSession(role: Role, secret: string, context: ProviderContext) {
  const accountToken = signedAccountToken(secret)
  const grant = await readProviderJson(context, `${accountOrigin}/user/oauth2/v2/grant`, json({ token: accountToken, appCode: 'be36d44aa36bfb5b', type: 1 }))
  const oauthToken = field(providerObject(expectSuccess(grant)).token)
  if (!headerToken.test(oauthToken)) throw new ProviderError('鹰角未返回明日方舟用户中心授权')
  const binding = new URL('/account/binding/v1/binding_list', bindingOrigin)
  binding.searchParams.set('token', oauthToken)
  binding.searchParams.set('appCode', 'arknights')
  const reply = providerObject(expectSuccess(await readProviderJson(context, binding)))
  const players = Array.isArray(reply.list) ? reply.list.map(providerObject)
    .filter(item => item.appCode === 'arknights').flatMap(item => Array.isArray(item.bindingList) ? item.bindingList.map(providerObject) : []) : []
  if (!players.some(player => field(player.uid) === role.roleUid && (!role.server || !field(player.channelId) || field(player.channelId) === role.server))) {
    throw new ProviderError('当前鹰角账号未授权此明日方舟角色，请核对森空岛凭据和角色')
  }
  const roleReply = await readProviderJson(context, `${bindingOrigin}/account/binding/v1/u8_token_by_uid`, json({ token: oauthToken, uid: role.roleUid }))
  const roleToken = field(providerObject(expectSuccess(roleReply)).token)
  if (!headerToken.test(roleToken)) throw new ProviderError('鹰角未返回有效的明日方舟角色授权')
  const login = await readProviderJsonWithHeaders(context, `${gameOrigin}/user/api/role/login`, json({ token: roleToken, source_from: '', share_type: '', share_by: '' }))
  expectSuccess(login.payload)
  const authHeaders = { 'x-account-token': accountToken, 'x-role-token': roleToken }
  let cookie = userCenterCookie(login.headers)
  if (!cookie) {
    const info = await readProviderJsonWithHeaders(context, `${gameOrigin}/user/api/role/info?source_from=&share_type=&share_by=`, { headers: authHeaders })
    expectSuccess(info.payload)
    cookie = userCenterCookie(info.headers)
  }
  if (!cookie) throw new ProviderError('明日方舟用户中心未发放有效会话')
  return { ...authHeaders, cookie }
}

function recordsForPage(role: Role, category: string, entries: unknown[]): Character[] {
  return entries.map(value => {
    const row = providerObject(value)
    const time = Number(row.gachaTs)
    const position = Number(row.pos)
    const rarity = Number(row.rarity) + 1
    const poolId = field(row.poolId)
    const characterId = field(row.charId)
    const character = field(row.charName)
    if (!Number.isSafeInteger(time) || time < 1_000_000_000_000 || time > 9_999_999_999_999 || !Number.isInteger(position)
      || position < 0 || position > 9 || !Number.isInteger(rarity) || rarity < 1 || rarity > 6 || !poolId || !characterId || !character) {
      throw new ProviderError('明日方舟返回了无法识别的寻访记录')
    }
    const id = createHash('sha256').update(JSON.stringify([role.id, role.roleUid, category, poolId, characterId, time, position])).digest('hex')
    return { id, roleId: role.id, roleUid: role.roleUid, category, pool: field(row.poolName) || category, poolId, time, position, character, rarity }
  })
}

export class ArknightsGacha {
  private readonly database: MasDatabase
  private readonly running = new Map<string, Promise<{ added: number; read: number; warnings: string[] }>>()

  constructor(database: MasDatabase) { this.database = database }

  busy(id: string) { return this.running.has(id) }

  async settle() { await Promise.allSettled(this.running.values()) }

  async remove(roleId: string, tx: DatabaseTransaction) {
    for (const row of await tx.list(recordsTable, { where: { roleId }, fields: ['id'] })) await tx.remove(recordsTable, row.id)
    for (const row of await tx.list(cursors, { fields: ['id'] })) if (row.id.startsWith(`${roleId}:`)) await tx.remove(cursors, row.id)
  }

  async query(role: Role, pool: string, page: number) {
    if (!Number.isInteger(page) || page < 1 || page > 100_000) throw new Error('寻访记录页码无效')
    const all = await this.database.list(recordsTable, { where: { roleId: role.id, roleUid: role.roleUid } })
    const pools = [...new Map(all.map(row => [row.poolId, { id: row.poolId, title: row.pool }])).values()]
    const filtered = (pool ? all.filter(row => row.poolId === pool) : all)
      .sort((a, b) => b.time - a.time || b.position - a.position || a.id.localeCompare(b.id))
    return { total: filtered.length, pools, rows: filtered.slice((page - 1) * pageSize, page * pageSize), pageSize }
  }

  sync(role: Role, openCredential: () => Promise<string>, context: ProviderContext) {
    const pending = this.running.get(role.id)
    if (pending) return pending
    const task = this.fetch(role, openCredential, context)
    this.running.set(role.id, task)
    const clean = () => { if (this.running.get(role.id) === task) this.running.delete(role.id) }
    void task.then(clean, clean)
    return task
  }

  private async fetch(role: Role, openCredential: () => Promise<string>, context: ProviderContext) {
    const headers = await roleSession(role, await openCredential(), context)
    const categoriesUrl = new URL('/user/api/inquiry/gacha/cate', gameOrigin)
    categoriesUrl.searchParams.set('uid', role.roleUid)
    const categories = expectSuccess(await readProviderJson(context, categoriesUrl, { headers }))
    if (!Array.isArray(categories) || categories.length > 80) throw new ProviderError('明日方舟未返回可识别的寻访分类')
    const categoryIds = [...new Set(categories.map(item => field(providerObject(item).id)))].filter(value => /^[\w-]{1,64}$/u.test(value))
    if (categories.length && !categoryIds.length) throw new ProviderError('明日方舟寻访分类无效')
    let added = 0
    let read = 0
    let completed = 0
    const warnings: string[] = []
    for (const category of categoryIds) {
      try {
        const limited = await this.fetchCategory(role, category, headers, context, (addedHere, readHere) => {
          added += addedHere
          read += readHere
        })
        completed++
        if (limited) warnings.push(`${category} 还有更早的记录，可再次获取以继续补齐`)
      } catch (error) {
        context.signal.throwIfAborted()
        if (error instanceof ProviderError && error.status !== 'failed') throw error
        warnings.push(`${category} 获取失败，请稍后重试`)
      }
    }
    if (categoryIds.length && !completed && !read) throw new ProviderError('明日方舟寻访记录暂时无法获取')
    return { added, read, warnings }
  }

  private async fetchCategory(role: Role, category: string, headers: Record<string, string>, context: ProviderContext,
    progress: (added: number, read: number) => void) {
    const storageKey = `${role.id}:${role.roleUid}:${category}`
    let cursor = await this.database.get(cursors, storageKey)
    const url = new URL('/user/api/inquiry/gacha/history', gameOrigin)
    url.search = new URLSearchParams({ uid: role.roleUid, category, size: '50' }).toString()
    for (let page = 0; page < maxPagesPerCategory; page++) {
      if (cursor) { url.searchParams.set('gachaTs', String(cursor.time)); url.searchParams.set('pos', String(cursor.position)) }
      const data = providerObject(expectSuccess(await readProviderJson(context, url, { headers })))
      if (!Array.isArray(data.list) || typeof data.hasMore !== 'boolean') throw new ProviderError('明日方舟寻访列表结构无效')
      const rows = recordsForPage(role, category, data.list)
      const last = rows.at(-1)
      if (data.hasMore && (!last || last.time === cursor?.time && last.position === cursor.position)) throw new ProviderError('明日方舟寻访分页未前进')
      context.signal.throwIfAborted()
      const added = await this.database.transaction(async tx => {
        let count = 0
        for (const row of rows) {
          if (!await tx.get(recordsTable, row.id)) count++
          await tx.put(recordsTable, row)
        }
        if (!data.hasMore) await tx.remove(cursors, storageKey)
        return count
      })
      progress(added, rows.length)
      if (!data.hasMore || !last) return false
      cursor = { id: storageKey, time: last.time, position: last.position }
    }
    if (cursor) await this.database.put(cursors, cursor)
    return true
  }
}
