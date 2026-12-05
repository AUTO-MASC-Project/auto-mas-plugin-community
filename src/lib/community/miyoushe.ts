import { createHash, randomBytes, randomInt } from 'node:crypto'
import { deterministicDeviceId, fetchMiyousheDeviceFp, registerMiyousheDevice } from './miyoushe-device.ts'
import {
  ProviderError, providerObject, readProviderJson,
  type CommunityMetric, type CommunityProvider, type CommunitySignResult, type CommunityTarget,
  type DiscoveredCommunityRole, type ProviderContext, type ServerOption,
} from './provider.ts'

const signBase = 'https://api-takumi.mihoyo.com/event/luna'
const zzzSignBase = 'https://act-nap-api.mihoyo.com/event/luna/zzz'
const rolesUrl = 'https://api-takumi.mihoyo.com/binding/api/getUserGameRolesByCookie'
const passportExchangeUrl = 'https://passport-api.mihoyo.com/account/ma-cn-session/app/exchange'
const passportCookieUrls = [
  'https://api-takumi.mihoyo.com/auth/api/getCookieAccountInfoBySToken',
  'https://passport-api.mihoyo.com/account/auth/api/getCookieAccountInfoBySToken',
] as const
const passportAppId = 'bll8iq97cem8'
const recordHost = 'https://api-takumi-record.mihoyo.com'
// Public request-format constants from the legacy MAS CN web and record clients.
const webSalt = 'DlOUwIupfU6YespEUWDJmXtutuXV6owG'
const signSalt = 't0qEgfub6cvueAPgR5m9aQWWVciEer7v'
const noteSalt = 'xV8v4Qu54lUKrEYFZkJhB8cuOh9Asafs'
const widgetSalt = '9ttJY72HxbjwWRNHJvn0n2AYue47nYsK'
const bbsUserAgent = 'Mozilla/5.0 (Linux; Android 12; Unspecified Device) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/103.0.5060.129 Mobile Safari/537.36 miHoYoBBS/2.99.1'
const zzzUserAgent = 'Mozilla/5.0 (Linux; Android 12; MI 8 SE Build/RQ3A.211001.001; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/111.0.5563.116 Mobile Safari/537.36 miHoYoBBS/2.73.1'
const verificationCodes = new Set([1034, 5003, 10035, 10041])
const uidKeys = ['stuid', 'stuid_v2', 'ltuid', 'account_id', 'login_uid', 'ltuid_v2', 'account_id_v2']
const legacyUidKeys = ['stuid', 'ltuid', 'account_id', 'login_uid']
const cookieAliases = {
  cookie_token_v2: 'cookie_token', stoken_v2: 'stoken', mid_v2: 'mid', ltmid_v2: 'mid', account_mid_v2: 'mid',
}
const authNames = new Set([...uidKeys, ...Object.keys(cookieAliases), ...Object.values(cookieAliases), 'ltoken', 'ltoken_v2'])

type WidgetSpec = {
  path: string
  ds: 'ios-widget' | 'data-empty' | 'record-empty'
  headers: Record<string, string>
  includeDevice?: boolean
  includeDeviceFp?: boolean
}

type Game = {
  id: string
  biz: string
  title: string
  actId: string
  signgame?: string
  base?: string
  serverOptions: readonly ServerOption[]
  note?: { path: string; headers: Record<string, string>; widget?: WidgetSpec; parse: (data: Record<string, unknown>) => CommunityMetric[] }
}

function session(input: string) {
  const text = input.trim()
  if (!text || text.length > 8192) throw new ProviderError('请输入有效的米游社凭据')
  const metadata = text.startsWith('{') ? sessionObject(text) : { cookie: text }
  if (typeof metadata.cookie !== 'string' || /[^\x20-\x7e]/.test(metadata.cookie)) {
    throw new ProviderError('米游社凭据的 Cookie 格式无效')
  }
  const cookies = new Map<string, string>()
  for (const field of metadata.cookie.split(';')) {
    const separator = field.indexOf('=')
    if (separator < 1) continue
    const key = field.slice(0, separator).trim()
    const value = field.slice(separator + 1).trim()
    if (authNames.has(key) && /^[^\s;,"]+$/.test(value)) cookies.set(key, value)
  }
  const uid = uidKeys.map(key => cookies.get(key)).find(value => value && /^\d+$/.test(value))
  if (!uid) throw new ProviderError('米游社 Cookie 缺少登录账号 UID')
  for (const key of legacyUidKeys) {
    if (!cookies.has(key)) cookies.set(key, uid)
  }
  for (const [source, destination] of Object.entries(cookieAliases)) {
    const value = cookies.get(source)
    if (value && !cookies.has(destination)) cookies.set(destination, value)
  }
  const signReady = cookies.has('cookie_token')
  const v2Stoken = cookies.get('stoken_v2') ?? (cookies.get('stoken')?.startsWith('v2_') ? cookies.get('stoken') : undefined)
  const noteReady = Boolean(v2Stoken) && cookies.has('mid')
  if (!signReady && !noteReady) throw new ProviderError('米游社 Cookie 缺少 cookie_token 或便笺所需的 v2 stoken 与 mid')
  const cookie = [...cookies.entries()].map(([key, value]) => `${key}=${value}`).join('; ')
  const activityCookies = new Map(cookies)
  if (v2Stoken) {
    activityCookies.set('stoken', v2Stoken)
    activityCookies.delete('stoken_v2')
  }
  const activityCookie = [...activityCookies.entries()].map(([key, value]) => `${key}=${value}`).join('; ')
  const secretValues = [...cookies].filter(([key]) => !uidKeys.includes(key)).map(([, value]) => value)
  return {
    uid, cookies, v2Stoken, mid: cookies.get('mid'), cookie, activityCookie,
    signReady, noteReady, secretValues, deviceId: deviceValue(metadata.deviceId), deviceFp: deviceValue(metadata.deviceFp),
  }
}

export function miyousheMissionHeaders(input: string) {
  const { cookies, uid, v2Stoken, mid, activityCookie, deviceId, deviceFp } = session(input)
  if (!cookies.get('stoken') || (v2Stoken && !mid)) throw new ProviderError('米游币需要完整登录凭据，请重新扫码登录米游社')
  return {
    cookie: activityCookie,
    'x-rpc-device_id': deviceId ?? deterministicDeviceId(uid),
    ...(deviceFp ? { 'x-rpc-device_fp': deviceFp } : {}),
  }
}

function serializeSession(credentials: ReturnType<typeof session>, cookieOverrides: Record<string, string>) {
  const merged = new Map(credentials.cookies)
  for (const [key, value] of Object.entries(cookieOverrides)) {
    if (value) merged.set(key, value)
  }
  const cookie = [...merged.entries()].map(([key, value]) => `${key}=${value}`).join('; ')
  return credentials.deviceId || credentials.deviceFp
    ? JSON.stringify({ cookie, deviceId: credentials.deviceId, deviceFp: credentials.deviceFp })
    : cookie
}

async function deriveCookieTokenFromStoken(
  credentials: ReturnType<typeof session>,
  context: ProviderContext,
): Promise<{ token?: string; reason?: string }> {
  if (!credentials.v2Stoken || !credentials.mid || !credentials.uid) {
    return { reason: '缺少 stoken_v2、mid 或 uid' }
  }
  const deviceId = credentials.deviceId ?? deterministicDeviceId(credentials.uid)
  let exchangeReason: string | undefined
  let lastReason = '未返回 cookie_token'

  const exchangeBody = JSON.stringify({
    dst_token_type: 4,
    src_token: { token: credentials.v2Stoken, token_type: 1 },
    mid: credentials.mid,
  })
  const exchangeProfiles = [
    { clientType: '3', version: '2.90.1', ua: 'Mozilla/5.0 miHoYoBBS/2.90.1 Capture/2.2.0' },
    { clientType: '2', version: '2.119.0', ua: 'okhttp/4.9.3' },
  ]
  for (const profile of exchangeProfiles) {
    try {
      const headers: Record<string, string> = {
        'content-type': 'application/json',
        'x-rpc-app_id': passportAppId,
        'x-rpc-client_type': profile.clientType,
        'x-rpc-device_id': deviceId,
        'x-rpc-app_version': profile.version,
        'x-rpc-sdk_version': profile.version,
        'x-rpc-account_version': profile.version,
        'x-rpc-game_biz': 'bbs_cn',
        'user-agent': profile.ua,
        DS: signature(context, noteSalt, String(randomInt(100000, 200000)), exchangeBody),
      }
      if (credentials.deviceFp) headers['x-rpc-device_fp'] = credentials.deviceFp
      const response = await readProviderJson(context, passportExchangeUrl, {
        method: 'POST',
        headers,
        body: exchangeBody,
      })
      if (businessState(response) !== 'success') {
        const code = response.retcode !== undefined ? `retcode=${String(response.retcode)}` : 'retcode 异常'
        const msg = typeof response.message === 'string' && response.message.trim()
          && !credentials.secretValues.some(secret => response.message!.toString().includes(secret))
          ? response.message.trim().slice(0, 60)
          : ''
        exchangeReason = msg ? `exchange ${code} (${msg})` : `exchange ${code}`
        continue
      }
      const data = providerObject(response.data)
      const tokenObj = providerObject(data.token)
      const raw = typeof tokenObj.token === 'string' ? tokenObj.token
        : typeof data.cookie_token === 'string' ? data.cookie_token
          : typeof data.cookie_token_v2 === 'string' ? data.cookie_token_v2 : ''
      const token = raw.trim()
      if (token && /^[^\s;,"]+$/.test(token)) return { token }
      exchangeReason = 'exchange 接口返回成功但无 cookie_token'
    } catch (error) {
      context.signal.throwIfAborted()
      exchangeReason = error instanceof Error ? `exchange: ${error.message.slice(0, 60)}` : 'exchange 请求失败'
    }
  }

  const stokenCookie = `stoken=${credentials.v2Stoken}; mid=${credentials.mid}; stuid=${credentials.uid}`
  const attempts: Record<string, string>[] = [
    {
      cookie: stokenCookie, accept: 'application/json, text/plain, */*', origin: 'https://webstatic.mihoyo.com',
      referer: 'https://act.mihoyo.com/', 'x-rpc-client_type': '5', 'x-rpc-app_version': '2.99.1',
      'x-rpc-game_biz': 'bbs_cn', 'x-rpc-device_id': deviceId, 'x-rpc-channel': 'miyousheluodi',
      'x-requested-with': 'com.mihoyo.hyperion', 'user-agent': bbsUserAgent,
    },
    {
      cookie: stokenCookie, 'x-rpc-client_type': '1', 'x-rpc-device_id': deviceId, 'x-rpc-game_biz': 'bbs_cn',
      'x-rpc-app_version': '2.63.1', 'user-agent': 'Hyperion/275 CFNetwork/1402.0.8 Darwin/22.2.0',
    },
  ]
  for (const url of passportCookieUrls) {
    for (const headers of attempts) {
      try {
        const response = await readProviderJson(context, url, { method: 'GET', headers })
        if (businessState(response) !== 'success') {
          const code = response.retcode !== undefined ? `retcode=${String(response.retcode)}` : 'retcode 异常'
          const msg = typeof response.message === 'string' && response.message.trim()
            && !credentials.secretValues.some(secret => response.message!.toString().includes(secret))
            ? response.message.trim().slice(0, 60)
            : ''
          lastReason = msg ? `${code} (${msg})` : code
          continue
        }
        const data = providerObject(response.data)
        const raw = typeof data.cookie_token === 'string' ? data.cookie_token : typeof data.cookie_token_v2 === 'string' ? data.cookie_token_v2 : ''
        const token = raw.trim()
        if (token && /^[^\s;,"]+$/.test(token)) return { token }
        lastReason = '接口返回成功但无 cookie_token'
      } catch (error) {
        context.signal.throwIfAborted()
        lastReason = error instanceof Error ? error.message.slice(0, 60) : '请求失败'
      }
    }
  }
  return { reason: exchangeReason ?? lastReason }
}

function sessionObject(text: string) {
  try { return providerObject(JSON.parse(text)) } catch { throw new ProviderError('米游社凭据 JSON 格式无效') }
}

function deviceValue(value: unknown) {
  if (value === undefined) return undefined
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(value)) throw new ProviderError('米游社凭据的设备标识格式无效')
  return value
}

function validateCredential(input: string) {
  const { cookie, deviceId, deviceFp } = session(input)
  return deviceId || deviceFp ? JSON.stringify({ cookie, deviceId, deviceFp }) : cookie
}

function role(target: CommunityTarget) {
  const { roleUid, server } = target
  if (!roleUid || !server || !/^[A-Za-z0-9_-]{1,80}$/.test(roleUid) || !/^[A-Za-z0-9_-]{1,80}$/.test(server)) {
    throw new ProviderError('请输入米游社绑定的国服角色 UID 和区服代码')
  }
  return { roleUid, server }
}

function signature(context: ProviderContext, salt: string, nonce: string, body = '', query = '') {
  const time = Math.floor(context.now.getTime() / 1000)
  const digest = createHash('md5').update(`salt=${salt}&t=${time}&r=${nonce}&b=${body}&q=${query}`).digest('hex')
  return `${time},${nonce},${digest}`
}

function simpleSignature(context: ProviderContext, salt: string, nonce: string) {
  const time = Math.floor(context.now.getTime() / 1000)
  const digest = createHash('md5').update(`salt=${salt}&t=${time}&r=${nonce}`).digest('hex')
  return `${time},${nonce},${digest}`
}

function optionalDeviceHeaders(headers: Headers, deviceId?: string, deviceFp?: string) {
  if (deviceId) headers.set('x-rpc-device_id', deviceId)
  if (deviceFp) headers.set('x-rpc-device_fp', deviceFp)
}

function businessState(payload: Record<string, unknown>): 'verification' | 'expired' | 'already' | 'success' | 'failed' {
  const { retcode, data } = payload
  const code = typeof retcode === 'string' && /^-?\d+$/.test(retcode) ? Number(retcode) : retcode
  const details = providerObject(data)
  if ((typeof code === 'number' && verificationCodes.has(code)) || payload.challenge || details.challenge || details.gt || details.is_risk === true) return 'verification'
  if (code === -100 || code === 10001) return 'expired'
  if (code === -5003) return 'already'
  return code === 0 ? 'success' : 'failed'
}

function awardMessage(data: unknown, credentials: ReturnType<typeof session>) {
  const award = providerObject(providerObject(data).award)
  const name = typeof award.name === 'string' ? award.name.trim() : ''
  const count = numberValue(award.cnt)
  if (name && /^[\p{L}\p{N} ·（）()_-]{1,40}$/u.test(name) && count !== undefined && !credentials.secretValues.some(value => name.includes(value))) {
    return `签到成功，${name} × ${count}`
  }
  return '签到成功'
}

async function sign(game: Game, target: CommunityTarget, context: ProviderContext): Promise<CommunitySignResult> {
  let credentials = session(target.credential)
  let deriveReason: string | undefined
  if (!credentials.signReady && credentials.noteReady) {
    const derived = await deriveCookieTokenFromStoken(credentials, context)
    if (derived.token) credentials = session(validateCredential(serializeSession(credentials, { cookie_token: derived.token, cookie_token_v2: derived.token })))
    else deriveReason = derived.reason
  }
  if (!credentials.signReady) {
    return {
      status: 'failed',
      message: deriveReason ? `米游社签到需要有效的 cookie_token（自动换取失败：${deriveReason}）` : '米游社签到需要有效的 cookie_token',
    }
  }
  const { roleUid: uid, server: region } = role(target)
  const base = game.base ?? signBase
  const params = new URLSearchParams({ lang: 'zh-cn', act_id: game.actId, region, uid })
  params.sort()
  const buildHeaders = (active: ReturnType<typeof session>) => {
    const headers = new Headers({
      accept: 'application/json', cookie: active.cookie, origin: 'https://act.mihoyo.com', referer: 'https://act.mihoyo.com/',
      'x-rpc-client_type': '5', 'x-rpc-app_version': '2.99.1',
    })
    optionalDeviceHeaders(headers, active.deviceId, active.deviceFp)
    if (game.signgame) headers.set('x-rpc-signgame', game.signgame)
    headers.set('DS', signature(context, signSalt, randomBytes(3).toString('hex'), '', params.toString()))
    return headers
  }
  let headers = buildHeaders(credentials)
  let info = await readProviderJson(context, `${base}/info?${params}`, { method: 'GET', headers })
  let state = businessState(info)
  if (state === 'expired' && credentials.noteReady) {
    const derived = await deriveCookieTokenFromStoken(credentials, context)
    if (derived.token) {
      credentials = session(validateCredential(serializeSession(credentials, { cookie_token: derived.token, cookie_token_v2: derived.token })))
      headers = buildHeaders(credentials)
      info = await readProviderJson(context, `${base}/info?${params}`, { method: 'GET', headers })
      state = businessState(info)
    }
  }
  if (state === 'already' || state === 'success' && providerObject(info.data).is_sign === true) {
    return { status: 'already', message: '今日已签到' }
  }
  if (state !== 'success') return signFailure(state, '获取米游社签到状态失败')

  const body = JSON.stringify({ act_id: game.actId, region, uid })
  const postHeaders = new Headers(headers)
  postHeaders.set('content-type', 'application/json;charset=utf-8')
  postHeaders.set('DS', signature(context, signSalt, randomBytes(3).toString('hex'), body))
  const response = await readProviderJson(context, `${base}/sign`, { method: 'POST', headers: postHeaders, body })
  const outcome = businessState(response)
  if (outcome === 'success') return { status: 'success', message: awardMessage(response.data, credentials) }
  if (outcome === 'already') return { status: 'already', message: '今日已签到' }
  return signFailure(outcome, '米游社未确认签到成功')
}

function signFailure(state: ReturnType<typeof businessState>, message: string): CommunitySignResult {
  if (state === 'verification') return { status: 'verification', message: '米游社要求验证，请在官方客户端完成后重试' }
  return { status: 'failed', message: state === 'expired' ? '米游社凭据已失效，请重新配置' : message }
}

async function activity(note: NonNullable<Game['note']>, target: CommunityTarget, context: ProviderContext): Promise<CommunityMetric[]> {
  const credentials = session(target.credential)
  if (!credentials.noteReady) throw new ProviderError('米游社便笺需要 v2 stoken 和 mid，请检查官方会话凭据', 'unavailable')
  const { roleUid, server } = role(target)
  const deviceId = credentials.deviceId ?? deterministicDeviceId(credentials.uid)
  let deviceFp = credentials.deviceFp
  if (!deviceFp) {
    deviceFp = await fetchMiyousheDeviceFp(context, deviceId, credentials.activityCookie)
    if (deviceFp) await registerMiyousheDevice(context, deviceId, deviceFp, credentials.activityCookie)
  }

  const query = new URLSearchParams({ role_id: roleUid, server }).toString()
  const primaryHeaders = new Headers({
    accept: 'application/json', cookie: credentials.activityCookie, ...note.headers,
    DS: signature(context, noteSalt, String(randomInt(100000, 200000)), '', query),
  })
  optionalDeviceHeaders(primaryHeaders, deviceId, deviceFp)

  let primaryError: ProviderError | undefined
  if (deviceFp) {
    try {
      const response = await readProviderJson(context, `${recordHost}${note.path}?${query}`, { method: 'GET', headers: primaryHeaders })
      const state = businessState(response)
      if (state === 'success') {
        const metrics = note.parse(providerObject(response.data))
        if (!metrics.length) throw new ProviderError('米游社未返回可读取的便笺数据', 'unavailable')
        return metrics
      }
      primaryError = state === 'verification'
        ? new ProviderError('米游社要求验证，请在官方客户端完成后重试', 'verification')
        : new ProviderError('米游社便笺不可用，请检查授权与角色区服', 'unavailable')
    } catch (error) {
      context.signal.throwIfAborted()
      if (error instanceof ProviderError && error.message.includes('未返回可读取')) throw error
      primaryError = error instanceof ProviderError ? error : new ProviderError('米游社便笺请求失败', 'failed')
    }
  } else {
    primaryError = new ProviderError('米游社便笺需要已授权设备的 ID 和指纹', 'unavailable')
  }

  if (note.widget) {
    const widget = note.widget
    const widgetHeaders = new Headers({
      accept: 'application/json', cookie: credentials.activityCookie, ...widget.headers,
    })
    if (widget.ds === 'ios-widget') {
      widgetHeaders.set('DS', simpleSignature(context, widgetSalt, randomBytes(3).toString('hex')))
    } else if (widget.ds === 'data-empty') {
      widgetHeaders.set('DS', signature(context, signSalt, String(randomInt(100000, 200000)), '', ''))
    } else {
      widgetHeaders.set('DS', signature(context, noteSalt, String(randomInt(100000, 200000)), '', ''))
    }
    optionalDeviceHeaders(widgetHeaders, widget.includeDevice ? deviceId : undefined, widget.includeDeviceFp ? deviceFp : undefined)
    try {
      const response = await readProviderJson(context, `${recordHost}${widget.path}`, { method: 'GET', headers: widgetHeaders })
      const state = businessState(response)
      if (state === 'success') {
        const metrics = note.parse(providerObject(response.data))
        if (metrics.length) return metrics
      }
    } catch {
      context.signal.throwIfAborted()
    }
  }

  throw primaryError
}

function numberValue(value: unknown) {
  const number = typeof value === 'string' && /^\d+$/.test(value.trim()) ? Number(value) : value
  return typeof number === 'number' && Number.isSafeInteger(number) && number >= 0 ? number : undefined
}

function metric(label: string, current: unknown, max: unknown, recovery?: unknown): CommunityMetric | undefined {
  const value = numberValue(current)
  const limit = numberValue(max)
  if (value === undefined || limit === undefined || limit === 0) return
  const seconds = numberValue(recovery)
  const display = `${value} / ${limit}`
  if (value >= limit || seconds === undefined) return { label, value: display }
  return { label, value: `${display} · ${seconds === 0 ? '即将回满' : `约 ${Math.ceil(seconds / 60)} 分钟回满`}` }
}

const progressCurrent = ['current', 'cur', 'completed', 'finished', 'finish', 'done', 'currentValue', 'current_value']
const progressLimit = ['total', 'target', 'max', 'maxProgress', 'totalCount', 'maxValue', 'max_value']

function firstCount(data: Record<string, unknown>, keys: string[]) {
  for (const key of keys) {
    const value = numberValue(data[key])
    if (value !== undefined) return value
  }
}

function nestedMetric(label: string, raw: unknown, recovery?: unknown, depth = 0): CommunityMetric | undefined {
  if (typeof raw === 'string') {
    const parts = raw.split('/')
    if (parts.length === 2) return metric(label, parts[0], parts[1], recovery)
    return
  }
  if (!raw || typeof raw !== 'object' || depth > 8) return
  const data = providerObject(raw)
  return metric(label, firstCount(data, progressCurrent), firstCount(data, progressLimit), recovery)
    ?? nestedMetric(label, data.progress, recovery, depth + 1)
    ?? nestedMetric(label, data.value, recovery, depth + 1)
}

function genshinDaily(fields: unknown) {
  const label = '每日委托'
  const data = providerObject(fields)
  return nestedMetric(label, fields)
    ?? metric(label, firstCount(data, ['finished_num', 'finished_task_num']), firstCount(data, ['total_num', 'total_task_num']))
}

function collect(...values: Array<CommunityMetric | undefined>) {
  return values.filter(value => value !== undefined)
}

function noteHeaders(version: string, page: string) {
  return {
    origin: 'https://webstatic.mihoyo.com', referer: 'https://webstatic.mihoyo.com/', 'x-rpc-client_type': '5',
    'x-rpc-app_version': '2.99.1', 'x-rpc-tool_version': version, 'x-rpc-page': page,
    'x-rpc-device_model': 'MI 8 SE', 'x-rpc-device_name': 'Xiaomi MI 8 SE', 'user-agent': bbsUserAgent,
  }
}

const games: Game[] = [
  {
    id: 'genshin', biz: 'hk4e_cn', title: '原神', actId: 'e202311201442471', signgame: 'hk4e',
    serverOptions: [
      { label: '天空岛（官服）', value: 'cn_gf01' },
      { label: '世界树（B服）', value: 'cn_qd01' },
    ],
    note: {
      path: '/game_record/app/genshin/api/dailyNote',
      headers: noteHeaders('v4.2.2-ys', 'v4.2.2-ys_#/ys/daily'),
      widget: {
        path: '/game_record/genshin/aapi/widget/v2',
        ds: 'ios-widget',
        includeDevice: true,
        includeDeviceFp: true,
        headers: {
          referer: 'https://app.mihoyo.com', 'x-rpc-client_type': '1', 'x-rpc-channel': 'appstore',
          'x-rpc-app_version': '2.99.1', 'x-rpc-device_model': 'MI 8 SE', 'x-rpc-device_name': 'Xiaomi MI 8 SE',
          'user-agent': bbsUserAgent,
        },
      },
      parse: data => collect(
        metric('原粹树脂', data.current_resin, data.max_resin, data.resin_recovery_time),
        genshinDaily(data.daily) ?? genshinDaily(data.daily_task) ?? metric('每日委托', data.finished_task_num, data.total_task_num),
        metric('洞天宝钱', data.current_home_coin, data.max_home_coin, data.home_coin_recovery_time),
      ),
    },
  },
  {
    id: 'hsr', biz: 'hkrpg_cn', title: '星穹铁道', actId: 'e202304121516551',
    serverOptions: [
      { label: '星穹列车（官服）', value: 'prod_gf_cn' },
      { label: '无名客（B服）', value: 'prod_qd_cn' },
    ],
    note: {
      path: '/game_record/app/hkrpg/api/note',
      headers: noteHeaders('v4.51.1', 'v4.51.1_#/rpg'),
      widget: {
        path: '/game_record/app/hkrpg/aapi/widget',
        ds: 'data-empty',
        headers: {
          referer: 'https://app.mihoyo.com', 'x-rpc-client_type': '2', 'x-rpc-app_version': '2.63.1',
          'x-rpc-channel': 'appstore', 'x-rpc-device_model': 'iPhone10,2', 'x-rpc-device_name': 'iPhone',
          'x-rpc-sys_version': '16.2', 'user-agent': 'WidgetExtension/231 CFNetwork/1390 Darwin/22.0.0',
        },
      },
      parse: data => collect(
        metric('开拓力', data.current_stamina, data.max_stamina, data.stamina_recover_time),
        nestedMetric('每日实训', data.daily) ?? nestedMetric('每日实训', data.daily_task)
          ?? metric('每日实训', data.current_train_score ?? data.current_training_score, data.max_train_score ?? data.max_training_score),
        metric('储备开拓力', data.current_reserve_stamina, data.max_reserve_stamina),
      ),
    },
  },
  {
    id: 'zzz', biz: 'nap_cn', title: '绝区零', actId: 'e202406242138391', signgame: 'zzz', base: zzzSignBase,
    serverOptions: [
      { label: '新艾利都（官服）', value: 'prod_gf_cn' },
      { label: 'B服', value: 'prod_qd_cn' },
    ],
    note: {
      path: '/event/game_record_zzz/api/zzz/note',
      headers: {
        origin: 'https://act.mihoyo.com', referer: 'https://act.mihoyo.com/', 'x-rpc-client_type': '2',
        'x-rpc-app_version': '2.73.1', 'x-rpc-channel': 'mihoyo', 'x-rpc-csm_source': 'myself',
        'x-rpc-sys_version': '12', 'x-requested-with': 'com.mihoyo.hyperion', 'user-agent': zzzUserAgent,
      },
      widget: {
        path: '/event/game_record_zzz/api/zzz/widget',
        ds: 'record-empty',
        includeDevice: true,
        headers: {
          origin: 'https://webstatic.mihoyo.com', referer: 'https://webstatic.mihoyo.com',
          'x-rpc-app_version': '2.40.1', 'x-rpc-client_type': '5', 'x-rpc-page': '3.1.3_#/rpg',
          'x-rpc-language': 'zh-cn', 'x-requested-with': 'com.mihoyo.hyperion',
          'user-agent': 'WidgetExtension/434 CFNetwork/1492.0.1 Darwin/23.3.0',
        },
      },
      parse: data => {
        const energy = providerObject(data.energy)
        const weekly = providerObject(data.weekly_task)
        return collect(nestedMetric('电量', energy.progress, energy.restore), nestedMetric('今日活跃度', data.vitality),
          metric('丽都周纪积分', weekly.cur_point, weekly.max_point))
      },
    },
  },
  {
    id: 'bh2', biz: 'bh2_cn', title: '崩坏学园2', actId: 'e202203291431091',
    serverOptions: [
      { label: '国服官服', value: 'gf01' },
      { label: '国服 B 服', value: 'qd01' },
    ],
  },
  {
    id: 'bh3', biz: 'bh3_cn', title: '崩坏3', actId: 'e202306201626331',
    serverOptions: [
      { label: '安卓官服', value: 'android01' },
      { label: 'iOS 官服', value: 'ios01' },
      { label: '渠道服 / B 服', value: 'bb01' },
    ],
  },
  {
    id: 'tot', biz: 'nxx_cn', title: '未定事件簿', actId: 'e202202251749321',
    serverOptions: [
      { label: '国服官服', value: 'cn_prod_gf01' },
      { label: '国服 B 服', value: 'cn_prod_qd01' },
    ],
  },
]

const gamesByBiz = new Map(games.map(game => [game.biz, game]))

export async function discoverMiyousheRoles(
  credential: string, context: ProviderContext,
): Promise<{ roles: DiscoveredCommunityRole[]; updatedCredential?: string }> {
  let currentCredential = credential
  let credentials = session(currentCredential)
  let updatedCredential: string | undefined

  const refreshCookieToken = async () => {
    const derived = await deriveCookieTokenFromStoken(credentials, context)
    if (!derived.token) return false
    currentCredential = validateCredential(serializeSession(credentials, { cookie_token: derived.token, cookie_token_v2: derived.token }))
    credentials = session(currentCredential)
    updatedCredential = currentCredential
    return true
  }

  if (!credentials.signReady && credentials.noteReady) {
    await refreshCookieToken()
  }

  const fetchRoles = async () => {
    const headers = new Headers({
      accept: 'application/json, text/plain, */*',
      cookie: credentials.cookie,
      origin: 'https://webstatic.mihoyo.com',
      referer: 'https://act.mihoyo.com/',
      'x-rpc-client_type': '5',
      'x-rpc-app_version': '2.99.1',
      'x-rpc-channel': 'miyousheluodi',
      'x-requested-with': 'com.mihoyo.hyperion',
      'user-agent': bbsUserAgent,
      DS: simpleSignature(context, webSalt, randomBytes(3).toString('hex')),
    })
    optionalDeviceHeaders(headers, credentials.deviceId ?? deterministicDeviceId(credentials.uid), credentials.deviceFp)
    return readProviderJson(context, rolesUrl, { method: 'GET', headers })
  }

  let response = await fetchRoles()
  let state = businessState(response)
  if (state === 'expired' && credentials.noteReady && await refreshCookieToken()) {
    response = await fetchRoles()
    state = businessState(response)
  }
  if (state === 'verification') throw new ProviderError('米游社角色查询触发风控验证，请在官方客户端检查后重试', 'verification')
  if (state === 'expired') throw new ProviderError('米游社凭据已失效，请重新扫码或更新凭据', 'unavailable')
  if (state !== 'success') throw new ProviderError('获取米游社绑定角色失败，请稍后重试')

  const rawList = providerObject(response.data).list
  if (!Array.isArray(rawList)) return { roles: [], updatedCredential }
  const entries: Record<string, unknown>[] = []
  for (const item of rawList) {
    const record = providerObject(item)
    if (Array.isArray(record.list)) {
      for (const nested of record.list) entries.push(providerObject(nested))
    } else {
      entries.push(record)
    }
  }
  const seen = new Set<string>()
  const roles: DiscoveredCommunityRole[] = []
  for (const item of entries) {
    const biz = typeof item.game_biz === 'string' ? item.game_biz.trim() : ''
    const game = gamesByBiz.get(biz)
    const roleUid = typeof item.game_uid === 'string' ? item.game_uid.trim() : typeof item.gameUid === 'string' ? item.gameUid.trim() : ''
    const server = typeof item.region === 'string' ? item.region.trim() : typeof item.server === 'string' ? item.server.trim() : ''
    if (!game || !roleUid || !server) continue
    const key = `${game.id}:${roleUid}:${server}`
    if (seen.has(key)) continue
    seen.add(key)
    const nickname = typeof item.nickname === 'string' && item.nickname.trim() ? item.nickname.trim() : `${game.title} (${roleUid})`
    roles.push({ profileId: `miyoushe-${game.id}`, roleUid, server, name: nickname.slice(0, 100) })
  }
  return { roles, updatedCredential }
}

export const miyousheProviders: CommunityProvider[] = games.map(game => {
  const note = game.note
  return {
    id: `miyoushe-${game.id}`, title: game.title, platform: '米游社', roleRequired: true, serverRequired: true,
    serverOptions: game.serverOptions,
    serverHint: '请选择该角色所在的国服大区。',
    credentialHint: note
      ? '填写已登录的米游社 Cookie（或直接扫码登录）。签到需要 UID 与 cookie_token；便笺需要 v2 stoken 与 mid。'
      : '填写已登录的米游社 Cookie（或直接扫码登录），需包含登录账号 UID 与 cookie_token。',
    validateCredential, sign: (target, context) => sign(game, target, context),
    activity: note ? (target, context) => activity(note, target, context) : undefined,
  }
})
