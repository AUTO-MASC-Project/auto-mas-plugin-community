import { createHash, createHmac } from 'node:crypto'
import {
  ProviderError, providerObject, readProviderJson,
  type CommunityMetric, type CommunityProvider, type CommunitySignResult, type CommunityTarget,
  type DiscoveredCommunityRole, type ProviderContext, type ServerOption,
} from './provider.ts'

const api = 'https://zonai.skland.com'
const gameSite = 'https://game.skland.com'
const bindingPath = '/api/v1/game/player/binding'
const refreshPath = '/web/v1/auth/refresh'
const grantCodeUrl = 'https://as.hypergryph.com/user/oauth2/v2/grant'
const credByCodeUrl = 'https://zonai.skland.com/web/v1/user/auth/generate_cred_by_code'
const sklandAppCode = '4ca99fa6b56cc2ba'
const arknightsAttendance = '/api/v1/game/attendance'
const endfieldAttendance = '/web/v1/game/endfield/attendance'
const arknightsPlayer = '/api/v1/game/player/info'
const endfieldPlayer = '/web/v1/game/endfield/card/detail'
const sklandUserAgent = 'Skland/1.21.0 (com.hypergryph.skland; build:102100065; iOS 17.6.0; ) Alamofire/5.7.1'
const sklandServerOptions: readonly ServerOption[] = [
  { label: '官服', value: '1' },
  { label: 'B服', value: '2' },
]
const credentialError = '请输入森空岛会话凭据（JSON），包含 cred、signToken 和 dId'
const verificationCodes = new Set([1034, 5003, 10035, 10041])

function isId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 32 && !/\D/.test(value)
}

function isHeaderValue(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 4096 && !/[^\x21-\x7e]/.test(value)
}

function parseCredential(input: string) {
  if (input.length > 16384) throw new ProviderError(credentialError)
  let credential: Record<string, unknown>
  try { credential = providerObject(JSON.parse(input)) }
  catch { throw new ProviderError(credentialError) }
  const { cred, signToken = credential.token, dId, platform, vName, oauthToken, userId } = credential
  if (!isHeaderValue(cred) || !isHeaderValue(signToken) || !isHeaderValue(dId)
    || (platform !== undefined && platform !== '1' && platform !== '2' && platform !== '3')
    || (vName !== undefined && (!isHeaderValue(vName) || !/^\d{1,4}(?:\.\d{1,4}){1,3}$/.test(vName)))
    || (oauthToken !== undefined && !isHeaderValue(oauthToken))
    || (userId !== undefined && (!isHeaderValue(userId) || userId.length > 64))) {
    throw new ProviderError(credentialError)
  }
  return { cred, signToken, dId, platform, vName, oauthToken, userId }
}

function validateCredential(input: string) {
  return JSON.stringify(parseCredential(input))
}

function role({ roleUid, server }: Pick<CommunityTarget, 'roleUid' | 'server'>) {
  if (!isId(roleUid) || !isId(server)) throw new ProviderError('请输入森空岛绑定的角色 UID 和数字服务器 ID')
  return { roleUid, server }
}

function signedRequest(
  context: ProviderContext, credential: ReturnType<typeof parseCredential>, url: URL,
  request: { method: 'GET' | 'POST'; body?: string; gameRole?: string; endfieldCard?: boolean; arknightsWidget?: boolean; serverTimeSec?: number },
) {
  const { cred, signToken, dId } = credential
  const platform = credential.platform ?? (request.endfieldCard ? '3' : '1')
  const vName = credential.vName ?? (request.endfieldCard ? '1.0.0' : '1.21.0')
  const nowSec = request.serverTimeSec ?? Math.floor(context.now.getTime() / 1000)
  const timestamp = String(nowSec - 2)
  const signedHeaders = { platform, timestamp, dId, vName }
  const content = request.method === 'GET' ? url.search.slice(1) : request.body ?? ''
  const data = url.pathname + content + timestamp + JSON.stringify(signedHeaders)
  const hmac = createHmac('sha256', signToken).update(data).digest('hex')
  const sign = createHash('md5').update(hmac).digest('hex')
  const headers = {
    cred, sign, ...signedHeaders, 'user-agent': sklandUserAgent,
    ...(request.method === 'POST' ? { 'content-type': 'application/json' } : {}),
    ...(request.gameRole ? { 'sk-game-role': request.gameRole, origin: gameSite, referer: `${gameSite}/` } : {}),
    ...(request.endfieldCard ? { 'x-requested-with': 'com.hypergryph.skland' } : {}),
    ...(request.arknightsWidget ? { os: 'iOS', manufacturer: 'Apple', nid: '1' } : {}),
  }
  return readProviderJson(context, url, { method: request.method, body: request.body, headers })
}

async function probeSklandServerTime(context: ProviderContext): Promise<number | undefined> {
  try {
    const response = await context.request(`${api}/`, {
      method: 'HEAD',
      headers: { 'cache-control': 'no-cache' },
      redirect: 'error',
      signal: AbortSignal.any([context.signal, AbortSignal.timeout(5000)]),
    })
    const dateHeader = response.headers.get('date')
    if (!dateHeader) return
    const parsed = Date.parse(dateHeader)
    if (Number.isFinite(parsed) && parsed > 0) return Math.floor(parsed / 1000)
  } catch {
    context.signal.throwIfAborted()
  }
}

async function refreshSklandCredential(
  context: ProviderContext,
  credential: ReturnType<typeof parseCredential>,
  serverTimeSec?: number,
): Promise<ReturnType<typeof parseCredential> | undefined> {
  try {
    const response = await signedRequest(context, credential, new URL(refreshPath, api), { method: 'GET', serverTimeSec })
    if (!responseError(response)) {
      const nextToken = bindingText(providerObject(response.data), 'token')
      if (nextToken && isHeaderValue(nextToken)) {
        return { ...credential, signToken: nextToken }
      }
    }
  } catch {
    context.signal.throwIfAborted()
  }
  if (!credential.oauthToken) return
  try {
    const grantResp = await readProviderJson(context, grantCodeUrl, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'user-agent': 'Mozilla/5.0 (Linux; Android 12; SM-A5560 Build/V417IR; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/101.0.4951.61 Safari/537.36; SKLand/1.52.1',
        dId: credential.dId,
        'x-requested-with': 'com.hypergryph.skland',
      },
      body: JSON.stringify({ appCode: sklandAppCode, token: credential.oauthToken, type: 0 }),
    })
    if (String(grantResp.status) !== '0') return
    const code = bindingText(providerObject(grantResp.data), 'code')
    if (!code) return
    const credResp = await readProviderJson(context, credByCodeUrl, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0.0.0 Safari/537.36',
        referer: 'https://www.skland.com/',
        origin: 'https://www.skland.com',
        dId: credential.dId,
        platform: '3',
        timestamp: String(serverTimeSec ?? Math.floor(context.now.getTime() / 1000)),
        vName: '1.0.0',
      },
      body: JSON.stringify({ code, kind: 1 }),
    })
    if (String(credResp.code) !== '0') return
    const data = providerObject(credResp.data)
    const cred = bindingText(data, 'cred')
    const signToken = bindingText(data, 'token')
    const userId = bindingText(data, 'userId') || credential.userId
    if (isHeaderValue(cred) && isHeaderValue(signToken)) {
      return { ...credential, cred, signToken, userId }
    }
  } catch {
    context.signal.throwIfAborted()
  }
}

async function signedRequestWithRecovery(
  context: ProviderContext,
  credential: ReturnType<typeof parseCredential>,
  url: URL,
  request: { method: 'GET' | 'POST'; body?: string; gameRole?: string; endfieldCard?: boolean; arknightsWidget?: boolean },
): Promise<{ response: Record<string, unknown>; updatedCredential?: string }> {
  const execute = async (active: ReturnType<typeof parseCredential>, serverTimeSec?: number) => {
    const response = await signedRequest(context, active, url, { ...request, serverTimeSec })
    const failure = responseError(response)
    if (failure) throw failure
    return response
  }

  try {
    return { response: await execute(credential) }
  } catch (error) {
    context.signal.throwIfAborted()
    if (!(error instanceof ProviderError) || error.status !== 'unavailable') throw error
    const serverTimeSec = await probeSklandServerTime(context)
    const localSec = Math.floor(context.now.getTime() / 1000)
    if (serverTimeSec !== undefined && Math.abs(serverTimeSec - localSec) > 15) {
      try {
        return { response: await execute(credential, serverTimeSec) }
      } catch (retryError) {
        context.signal.throwIfAborted()
        if (!(retryError instanceof ProviderError) || retryError.status !== 'unavailable') throw retryError
      }
    }
    const refreshed = await refreshSklandCredential(context, credential, serverTimeSec)
    if (!refreshed) throw error
    const response = await execute(refreshed, serverTimeSec)
    return { response, updatedCredential: JSON.stringify(refreshed) }
  }
}

function responseError(response: Record<string, unknown>) {
  const data = providerObject(response.data)
  const code = Number(response.code)
  const message = typeof response.message === 'string' ? response.message : ''
  if (verificationCodes.has(Math.abs(code)) || response.challenge || response.captcha || response.gt || data.challenge || data.captcha || data.gt
    || /验证码|安全验证|风控|captcha|security verification/iu.test(message)) {
    return new ProviderError('森空岛要求安全验证，请在官方客户端完成', 'verification')
  }
  if (response.code === 0 || response.code === '0') return
  if (/用户未登录|登录失效|登录过期|unauthenticated|not logged in/iu.test(message)) {
    return new ProviderError('森空岛会话已失效，请重新配置凭据', 'unavailable')
  }
  return new ProviderError('森空岛请求失败，请在官方客户端检查账号状态')
}

async function signIn(target: CommunityTarget, context: ProviderContext, endfield: boolean): Promise<CommunitySignResult> {
  try {
    const credential = parseCredential(target.credential)
    const { roleUid, server } = role(target)
    const response = endfield
      ? await signedRequest(context, credential, new URL(endfieldAttendance, api), { method: 'POST', gameRole: `3_${roleUid}_${server}` })
      : await signedRequest(context, credential, new URL(arknightsAttendance, api), {
        method: 'POST', body: JSON.stringify({ uid: roleUid, gameId: target.attendanceGameId ?? server }),
      })
    const failure = responseError(response)
    if (!failure) {
      const data = providerObject(response.data)
      const materials = providerObject(data.resourceInfoMap)
      const entries = Array.isArray(data.awards) ? data.awards : Array.isArray(data.awardIds) ? data.awardIds : []
      const awards = entries.slice(0, 16).flatMap(entry => {
        const item = providerObject(entry)
        const resource = providerObject(item.resource ?? materials[bindingText(item, 'id', 'resourceId') || String(entry)])
        const name = bindingText(resource, 'name').slice(0, 80)
        const count = numericValue(item.count ?? resource.count)
        return name ? [`${name}${count === undefined ? '' : ` × ${count}`}`] : []
      })
      return { status: 'success', message: ['签到成功', ...awards].join(' · ') }
    }
    const message = typeof response.message === 'string' ? response.message : ''
    if (failure.status === 'failed' && (Number(response.code) === 10001 || /请勿重复签到|今日已签到|Please do not sign in again/iu.test(message))) {
      return { status: 'already', message: '今天已签到' }
    }
    throw failure
  } catch (error) {
    context.signal.throwIfAborted()
    if (!(error instanceof ProviderError)) throw error
    return { status: error.status === 'verification' ? 'verification' : 'failed', message: error.message }
  }
}

function numericValue(value: unknown): number | undefined {
  const normalized = typeof value === 'string' ? value.trim() : value
  const parsed = isId(normalized) && normalized.length <= 10 ? Number(normalized) : normalized
  return typeof parsed === 'number' && Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : undefined
}

type Progress = [current: number, total: number]

function progress(currentValue: unknown, totalValue: unknown): Progress | undefined {
  const current = numericValue(currentValue)
  const total = numericValue(totalValue)
  if (current !== undefined && total !== undefined && total > 0) return [current, total]
}

function firstNumeric(data: Record<string, unknown>, keys: string[]) {
  return keys.map(key => numericValue(data[key])).find(value => value !== undefined)
}

function readProgress(value: unknown, depth = 0): Progress | undefined {
  if (typeof value === 'string') {
    const [current, total, extra] = value.split('/', 3)
    return extra === undefined ? progress(current, total) : undefined
  }
  const data = providerObject(value)
  const current = firstNumeric(data, ['current', 'cur', 'completed', 'finished', 'finish', 'done', 'currentValue', 'current_value'])
  const total = firstNumeric(data, ['total', 'target', 'max', 'maxProgress', 'totalCount', 'maxValue', 'max_value'])
  return progress(current, total) ?? (depth < 3 ? readProgress(data.progress, depth + 1) ?? readProgress(data.value, depth + 1) : undefined)
}

function addMetric(metrics: CommunityMetric[], label: string, pair?: Progress, recovery?: number) {
  if (!pair) return
  const [current, total] = pair
  let value = `${current} / ${total}`
  if (recovery !== undefined && current < total) {
    value += recovery ? ` · 约 ${Math.ceil(recovery / 60)} 分钟回满` : ' · 即将回满'
  }
  metrics.push({ label, value })
}

function addTasks(metrics: CommunityMetric[], label: string, value: unknown) {
  const pair = readProgress(value)
  if (pair) {
    addMetric(metrics, label, pair)
    return true
  }
  const data = providerObject(value)
  for (const section of [data.items, data.tasks, data.list]) {
    if (!Array.isArray(section)) continue
    const tasks = section.slice(0, 12).map(item => readProgress(item)).filter(item => item !== undefined)
    if (!tasks.length) continue
    for (const [index, task] of tasks.entries()) addMetric(metrics, `${label} ${index + 1}`, task)
    return true
  }
  return false
}

function arknightsMetrics(data: Record<string, unknown>, metrics: CommunityMetric[]) {
  const ap = providerObject(data.status).ap ?? data.ap
  const pair = readProgress(ap)
  if (pair) {
    let [current, total] = pair
    let recovery: number | undefined
    const currentTs = numericValue(data.currentTs)
    const lastAddTs = numericValue(providerObject(ap).lastApAddTime)
    if (current < total && currentTs !== undefined && lastAddTs !== undefined && lastAddTs > 0) {
      const elapsed = Math.max(0, currentTs - lastAddTs)
      current = Math.min(total, current + Math.floor(elapsed / 360))
      const completeAt = numericValue(providerObject(ap).completeRecoveryTime)
      recovery = Math.max(0, completeAt ? completeAt - currentTs : (total - current) * 360 - elapsed % 360)
    }
    addMetric(metrics, '理智', [current, total], recovery)
  }
  const routine = providerObject(data.routine)
  if (!addTasks(metrics, '每日任务', routine.daily)) addTasks(metrics, '每日任务', data.daily)
  if (!addTasks(metrics, '每周任务', routine.weekly)) addTasks(metrics, '每周任务', data.weekly)
}

function endfieldMetrics(data: Record<string, unknown>, metrics: CommunityMetric[]) {
  const detail = providerObject(data.detail)
  const ap = providerObject(detail.dungeon)
  const pair = progress(ap.curStamina, ap.maxStamina)
  if (pair) {
    const currentTs = numericValue(detail.currentTs) ?? numericValue(data.currentTs)
    const maxTs = numericValue(ap.maxTs)
    const recovery = maxTs && currentTs ? Math.max(0, maxTs - currentTs) : Math.max(0, pair[1] - pair[0]) * 432
    addMetric(metrics, '理智', pair, recovery)
  }
  const daily = providerObject(detail.dailyMission)
  const weekly = providerObject(detail.weeklyMission)
  addMetric(metrics, '每日任务', progress(daily.dailyActivation, daily.maxDailyActivation))
  addMetric(metrics, '每周任务', progress(weekly.score, weekly.total))
}

async function playerMetrics(target: CommunityTarget, context: ProviderContext, endfield: boolean): Promise<CommunityMetric[]> {
  const credential = parseCredential(target.credential)
  const { roleUid, server } = role(target)
  const url = new URL(endfield ? endfieldPlayer : arknightsPlayer, api)
  url.search = new URLSearchParams(endfield ? { roleId: roleUid, serverId: server }
    : { uid: roleUid, ts: String(Math.floor(context.now.getTime() / 1000)) }).toString()
  const { response } = await signedRequestWithRecovery(context, credential, url, {
    method: 'GET', endfieldCard: endfield, arknightsWidget: !endfield, gameRole: endfield ? `3_${roleUid}_${server}` : undefined,
  })
  const data = providerObject(response.data)
  const metrics: CommunityMetric[] = []
  if (endfield) endfieldMetrics(data, metrics)
  else arknightsMetrics(data, metrics)
  if (!metrics.length) throw new ProviderError('森空岛未返回可用的活动数据，请检查角色及数据展示设置', 'unavailable')
  return metrics
}

function bindingText(record: Record<string, unknown>, ...keys: string[]): string {
  for (const key of keys) {
    const value = record[key]
    if (typeof value === 'string' && value.trim()) return value.trim()
    if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  }
  return ''
}

function arknightsServer(binding: Record<string, unknown>, uid: string) {
  const channel = bindingText(binding, 'channelName', 'channel_name').replace(/\s+/gu, '').toLowerCase()
  if (/^(?:b服|bilibili(?:服)?|哔哩哔哩(?:服)?)$/u.test(channel)) return '2'
  if (/^(?:官服|官方(?:服)?|鹰角(?:网络|官方)?)$/u.test(channel)) return '1'
  const official = binding.isOfficial ?? binding.is_official
  if (typeof official === 'boolean') return official ? '1' : '2'
  for (const key of ['channelId', 'channel_id', 'channelMasterId', 'channel_master_id']) {
    const code = bindingText(binding, key)
    if (code === '1' || code === '2') return code
  }
  return uid.startsWith('5') ? '2' : '1'
}

export async function discoverSklandRoles(
  credential: string, context: ProviderContext,
): Promise<{ roles: DiscoveredCommunityRole[]; updatedCredential?: string }> {
  const parsed = parseCredential(credential)
  const { response, updatedCredential } = await signedRequestWithRecovery(context, parsed, new URL(bindingPath, api), { method: 'GET' })

  const rawData = response.data
  let groups: unknown[] = []
  if (Array.isArray(rawData)) {
    groups = rawData
  } else {
    const data = providerObject(rawData)
    if (Array.isArray(data.list)) groups = data.list
    else if (data.appCode) groups = [data]
  }
  const seen = new Set<string>()
  const roles: DiscoveredCommunityRole[] = []
  for (const rawGroup of groups) {
    const group = providerObject(rawGroup)
    const appCode = bindingText(group, 'appCode', 'app_code')
    const list = Array.isArray(group.bindingList) ? group.bindingList : Array.isArray(group.binding_list) ? group.binding_list : []
    if (appCode === 'arknights') {
      for (const rawEntry of list) {
        const entry = providerObject(rawEntry)
        const roleUid = bindingText(entry, 'uid')
        if (!isId(roleUid)) continue
        const server = arknightsServer(entry, roleUid)
        // Better-MAS-Tools reads the channel name separately from the attendance game ID.
        const gameId = bindingText(entry, 'gameId', 'game_id', 'channelMasterId', 'channel_master_id')
        const key = `skland-arknights:${roleUid}:${server}`
        if (seen.has(key)) continue
        seen.add(key)
        const name = bindingText(entry, 'nickName', 'nickname', 'name') || `明日方舟 (${roleUid})`
        roles.push({ profileId: 'skland-arknights', roleUid, server, name: name.slice(0, 100),
          ...(isId(gameId) ? { attendanceGameId: gameId } : {}) })
      }
    } else if (appCode === 'endfield') {
      for (const rawEntry of list) {
        const entry = providerObject(rawEntry)
        const nested = Array.isArray(entry.roles) ? entry.roles : [entry]
        const fallbackServer = bindingText(entry, 'serverId', 'server_id') || '1'
        for (const rawRole of nested) {
          const item = providerObject(rawRole)
          const roleUid = bindingText(item, 'roleId', 'role_id')
          const server = bindingText(item, 'serverId', 'server_id') || fallbackServer
          if (!isId(roleUid) || !isId(server)) continue
          const key = `skland-endfield:${roleUid}:${server}`
          if (seen.has(key)) continue
          seen.add(key)
          const name = bindingText(item, 'nickname', 'nickName', 'name') || `终末地 (${roleUid})`
          roles.push({ profileId: 'skland-endfield', roleUid, server, name: name.slice(0, 100) })
        }
      }
    }
  }
  return { roles, updatedCredential }
}

export const sklandProviders: CommunityProvider[] = [
  {
    id: 'skland-arknights', title: '明日方舟', platform: '森空岛',
    credentialHint: '提供已授权森空岛会话的 cred、signToken、dId（JSON），或直接扫码登录。角色 UID 对应绑定信息的 uid。',
    roleRequired: true, serverRequired: true, serverOptions: sklandServerOptions, serverHint: '请选择明日方舟所在渠道服。',
    validateCredential, validateRole: role,
    sign: (target, context) => signIn(target, context, false),
    activity: (target, context) => playerMetrics(target, context, false),
  },
  {
    id: 'skland-endfield', title: '明日方舟：终末地', platform: '森空岛',
    credentialHint: '提供已授权森空岛会话的 cred、signToken、dId（JSON），或直接扫码登录。角色 UID 对应绑定信息的 roleId。',
    roleRequired: true, serverRequired: true, serverOptions: sklandServerOptions, serverHint: '请选择终末地所在渠道服。',
    validateCredential, validateRole: role,
    sign: (target, context) => signIn(target, context, true),
    activity: (target, context) => playerMetrics(target, context, true),
  },
]
