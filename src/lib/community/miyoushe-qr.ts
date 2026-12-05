import { createHash, randomInt, randomUUID } from 'node:crypto'
import { fetchMiyousheDeviceFp, registerMiyousheDevice } from './miyoushe-device.ts'
import { miyousheProviders } from './miyoushe.ts'
import { ProviderError, providerObject, readProviderJson, readProviderJsonWithHeaders, type ProviderContext } from './provider.ts'

const appCreateUrl = 'https://passport-api.mihoyo.com/account/ma-cn-passport/app/createQRLogin'
const appCheckUrl = 'https://passport-api.mihoyo.com/account/ma-cn-passport/app/queryQRLoginStatus'
const passportExchangeUrl = 'https://passport-api.mihoyo.com/account/ma-cn-session/app/exchange'
const webCreateUrl = 'https://passport-api.miyoushe.com/account/ma-cn-passport/web/createQRLogin'
const webCheckUrl = 'https://passport-api.miyoushe.com/account/ma-cn-passport/web/queryQRLoginStatus'
const ltokenUrl = 'https://passport-api.mihoyo.com/account/auth/api/getLTokenBySToken'
const cookieTokenUrls = [
  'https://api-takumi.mihoyo.com/auth/api/getCookieAccountInfoBySToken',
  'https://passport-api.mihoyo.com/account/auth/api/getCookieAccountInfoBySToken',
] as const
const multiTokenUrl = 'https://api-takumi.mihoyo.com/auth/api/getMultiTokenByLoginTicket'

const appId = 'bll8iq97cem8'
const appVersion = '2.90.1'
const appUserAgent = 'Mozilla/5.0 miHoYoBBS/2.90.1 Capture/2.2.0'
const appSalt = 'xV8v4Qu54lUKrEYFZkJhB8cuOh9Asafs'
const defaultWebDeviceFp = '38d7fa104e5d7'

const cookieAliases: Record<string, string> = {
  cookie_token_v2: 'cookie_token',
  stoken_v2: 'stoken',
  ltuid_v2: 'stuid',
  stuid_v2: 'stuid',
  account_id_v2: 'account_id',
  mid_v2: 'mid',
  ltmid_v2: 'mid',
  account_mid_v2: 'mid',
  ltoken_v2: 'ltoken',
}

const knownCookieFields = [
  'uni_web_token', 'cookie_token', 'cookie_token_v2', 'stoken', 'stoken_v2',
  'mid', 'mid_v2', 'ltmid_v2', 'account_mid_v2', 'ltoken', 'ltoken_v2',
  'stuid', 'stuid_v2', 'ltuid', 'ltuid_v2', 'account_id', 'account_id_v2', 'login_uid', 'login_ticket',
] as const

const uidKeys = ['stuid', 'stuid_v2', 'ltuid', 'ltuid_v2', 'account_id', 'account_id_v2', 'login_uid'] as const
const midKeys = ['mid', 'mid_v2', 'ltmid_v2', 'account_mid_v2'] as const

export type MiyousheQrChallenge = {
  mode: 'app' | 'web'
  ticket: string
  qrUrl: string
  device: string
}

export type QrPollResult =
  | { status: 'waiting' | 'scanned' | 'expired' | 'canceled'; message?: string }
  | { status: 'confirmed'; credential: string }

function stringField(value: unknown): string {
  return typeof value === 'string' ? value.trim() : typeof value === 'number' && Number.isFinite(value) ? String(value) : ''
}

function isZeroRetcode(value: unknown): boolean {
  return value === 0 || value === '0'
}

function isExpiredMessage(message: string): boolean {
  const lower = message.toLowerCase()
  return ['expired', 'expire', 'invalid qr', '二维码已过期', '二维码失效', '二维码无效'].some(marker => lower.includes(marker))
}

function appQrHeaders(context: ProviderContext, device: string, body: string): Record<string, string> {
  const timestamp = String(Math.floor(context.now.getTime() / 1000))
  const nonce = String(randomInt(100000, 200000))
  const digest = createHash('md5').update(`salt=${appSalt}&t=${timestamp}&r=${nonce}&b=${body}&q=`).digest('hex')
  return {
    'x-rpc-app_id': appId,
    'x-rpc-client_type': '3',
    'x-rpc-device_id': device,
    'x-rpc-app_version': appVersion,
    'x-rpc-sdk_version': appVersion,
    'x-rpc-account_version': appVersion,
    'x-rpc-game_biz': 'bbs_cn',
    'user-agent': appUserAgent,
    'content-type': 'application/json',
    DS: `${timestamp},${nonce},${digest}`,
  }
}

function webQrHeaders(device: string): Record<string, string> {
  return {
    'x-rpc-app_id': appId,
    'x-rpc-client_type': '4',
    'x-rpc-game_biz': 'bbs_cn',
    'x-rpc-device_fp': defaultWebDeviceFp,
    'x-rpc-device_id': device,
    'content-type': 'application/json',
  }
}

function parseAppQrData(data: Record<string, unknown>): { qrUrl: string; ticket: string } | undefined {
  const qrUrl = stringField(data.url)
  if (!qrUrl) return
  let parsed: URL
  try { parsed = new URL(qrUrl) } catch { return }
  if (parsed.protocol !== 'https:' || parsed.hostname.toLowerCase() !== 'user.mihoyo.com' || parsed.pathname.toLowerCase() !== '/login-platform/mobile.html') {
    return
  }
  const ticket = stringField(data.ticket) || stringField(parsed.searchParams.get('tk'))
  if (!ticket) return
  return { qrUrl, ticket }
}

function parseCookieString(raw: string, out: Map<string, string>) {
  for (const part of raw.split(';')) {
    const separator = part.indexOf('=')
    if (separator < 1) continue
    const key = part.slice(0, separator).trim()
    const value = part.slice(separator + 1).trim()
    if (key && value && !out.has(key)) out.set(key, value)
  }
}

function addAliases(cookies: Map<string, string>) {
  for (const [legacy, v2] of [['cookie_token', 'cookie_token_v2'], ['stoken', 'stoken_v2'], ['ltoken', 'ltoken_v2']] as const) {
    const value = cookies.get(legacy)
    if (!cookies.has(v2) && value?.startsWith('v2_')) cookies.set(v2, value)
  }
  for (const [source, target] of Object.entries(cookieAliases)) {
    const value = cookies.get(source)
    if (value && !cookies.has(target)) cookies.set(target, value)
  }
  const uid = uidKeys.map(key => cookies.get(key)).find(Boolean)
  if (uid) {
    for (const key of uidKeys) if (!cookies.has(key)) cookies.set(key, uid)
  }
  const mid = midKeys.map(key => cookies.get(key)).find(Boolean)
  if (mid) {
    for (const key of midKeys) if (!cookies.has(key)) cookies.set(key, mid)
  }
}

function extractBodyCookies(payload: unknown, out: Map<string, string>, depth = 0) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return
  const data = payload as Record<string, unknown>
  for (const key of knownCookieFields) {
    const value = stringField(data[key])
    if (value && !out.has(key)) out.set(key, value)
  }
  const userInfo = providerObject(data.user_info)
  const aid = stringField(userInfo.aid || userInfo.uid || userInfo.account_id)
  const mid = stringField(userInfo.mid)
  if (aid) {
    if (!out.has('account_id_v2')) out.set('account_id_v2', aid)
    if (!out.has('ltuid_v2')) out.set('ltuid_v2', aid)
  }
  if (mid && !out.has('mid')) out.set('mid', mid)

  if (Array.isArray(data.tokens)) {
    for (const item of data.tokens) {
      const tokenInfo = providerObject(item)
      const token = stringField(tokenInfo.token)
      if (!token) continue
      const name = stringField(tokenInfo.name)
      if (name && (knownCookieFields as readonly string[]).includes(name) && !out.has(name)) {
        out.set(name, token)
      } else if (stringField(tokenInfo.token_type) === '1' && !out.has('stoken_v2')) {
        out.set('stoken_v2', token)
        if (!out.has('stoken')) out.set('stoken', token)
      }
    }
  } else if (data.tokens && typeof data.tokens === 'object') {
    const tokens = providerObject(data.tokens)
    for (const key of knownCookieFields) {
      const value = stringField(tokens[key])
      if (value && !out.has(key)) out.set(key, value)
    }
  }

  for (const key of ['cookie', 'cookies', 'cookie_str', 'cookies_str'] as const) {
    const value = data[key]
    if (typeof value === 'string') parseCookieString(value, out)
    else if (value && typeof value === 'object' && !Array.isArray(value)) {
      for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
        const text = stringField(v)
        if (k && text && !out.has(k)) out.set(k, text)
      }
    }
  }

  if (depth < 2) {
    for (const key of ['data', 'result', 'payload', 'login_data'] as const) {
      let nested: unknown = data[key]
      if (typeof nested === 'string') {
        try { nested = JSON.parse(nested) } catch { nested = undefined }
      }
      if (nested && typeof nested === 'object' && !Array.isArray(nested)) {
        extractBodyCookies(nested, out, depth + 1)
      }
    }
  }
}

function extractSetCookies(headers: Headers, out: Map<string, string>) {
  const list = typeof headers.getSetCookie === 'function' ? headers.getSetCookie() : []
  for (const header of list) {
    const first = header.split(';', 1)[0] ?? ''
    const separator = first.indexOf('=')
    if (separator < 1) continue
    const key = first.slice(0, separator).trim()
    const value = first.slice(separator + 1).trim()
    if (key && value) out.set(key, value)
  }
}

async function supplementStokenFromTicket(context: ProviderContext, cookies: Map<string, string>) {
  const ticket = cookies.get('login_ticket')
  const uid = uidKeys.map(key => cookies.get(key)).find(Boolean)
  if (!ticket || !uid) return
  try {
    const url = new URL(multiTokenUrl)
    url.search = new URLSearchParams({ login_ticket: ticket, token_types: '3', uid }).toString()
    const payload = await readProviderJson(context, url, { method: 'GET' })
    if (!isZeroRetcode(payload.retcode)) return
    const list = providerObject(payload.data).list
    if (!Array.isArray(list)) return
    for (const entry of list) {
      const info = providerObject(entry)
      const name = stringField(info.name)
      const token = stringField(info.token)
      if (!token) continue
      if (name === 'stoken' || name === 'stoken_v2') {
        if (!cookies.has('stoken')) cookies.set('stoken', token)
        if (name === 'stoken_v2' || token.startsWith('v2_')) {
          if (!cookies.has('stoken_v2')) cookies.set('stoken_v2', token)
          const mid = stringField(info.mid)
          if (mid && !cookies.has('mid')) cookies.set('mid', mid)
        }
      } else if (name === 'ltoken' || name === 'ltoken_v2') {
        if (!cookies.has('ltoken')) cookies.set('ltoken', token)
        if (name === 'ltoken_v2' && !cookies.has('ltoken_v2')) cookies.set('ltoken_v2', token)
      }
    }
  } catch {
    context.signal.throwIfAborted()
  }
}

async function supplementTokensByStoken(context: ProviderContext, cookies: Map<string, string>, device: string) {
  addAliases(cookies)
  const stoken = cookies.get('stoken_v2') ?? cookies.get('stoken')
  const mid = cookies.get('mid')
  const uid = uidKeys.map(key => cookies.get(key)).find(Boolean)
  if (!stoken || !mid || !uid) return

  const pending: Array<readonly ['ltoken' | 'cookie_token', readonly string[]]> = []
  if (!cookies.has('ltoken')) pending.push(['ltoken', [ltokenUrl]])
  if (!cookies.has('cookie_token')) pending.push(['cookie_token', cookieTokenUrls])
  if (!pending.length) return

  const androidHeaders = {
    cookie: `stoken=${stoken}; mid=${mid}; stuid=${uid}`,
    accept: 'application/json, text/plain, */*',
    origin: 'https://webstatic.mihoyo.com',
    referer: 'https://act.mihoyo.com/',
    'x-rpc-client_type': '5',
    'x-rpc-device_id': device,
    'x-rpc-game_biz': 'bbs_cn',
    'x-rpc-app_version': '2.99.1',
    'x-rpc-channel': 'miyousheluodi',
    'x-requested-with': 'com.mihoyo.hyperion',
    'user-agent': 'Mozilla/5.0 (Linux; Android 12; Unspecified Device) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/103.0.5060.129 Mobile Safari/537.36 miHoYoBBS/2.99.1',
  }
  const iosHeaders = {
    cookie: `stoken=${stoken}; mid=${mid}; stuid=${uid}`,
    'x-rpc-client_type': '1',
    'x-rpc-device_id': device,
    'x-rpc-game_biz': 'bbs_cn',
    'x-rpc-app_version': '2.63.1',
    'user-agent': 'Hyperion/275 CFNetwork/1402.0.8 Darwin/22.2.0',
  }
  for (const [field, urls] of pending) {
    let resolved = false
    const dstTokenType = field === 'cookie_token' ? 4 : 2
    const exchangeBody = JSON.stringify({
      dst_token_type: dstTokenType,
      src_token: { token: stoken, token_type: 1 },
      mid,
    })
    for (const headers of [
      appQrHeaders(context, device, exchangeBody),
      {
        ...appQrHeaders(context, device, exchangeBody),
        'x-rpc-client_type': '2',
        'x-rpc-app_version': '2.119.0',
        'user-agent': 'okhttp/4.9.3',
      },
    ]) {
      try {
        const payload = await readProviderJson(context, passportExchangeUrl, {
          method: 'POST',
          headers,
          body: exchangeBody,
        })
        if (!isZeroRetcode(payload.retcode)) continue
        const data = providerObject(payload.data)
        const tokenObj = providerObject(data.token)
        const value = stringField(tokenObj.token) || stringField(data[field])
        if (!value) continue
        cookies.set(field, value)
        resolved = true
        break
      } catch {
        context.signal.throwIfAborted()
      }
    }
    if (resolved) continue

    const candidates = field === 'cookie_token' ? [androidHeaders, iosHeaders] : [iosHeaders, androidHeaders]
    for (const url of urls) {
      if (resolved) break
      for (const headers of candidates) {
        try {
          const { payload, headers: responseHeaders } = await readProviderJsonWithHeaders(context, url, { method: 'GET', headers })
          if (!isZeroRetcode(payload.retcode)) continue
          const data = providerObject(payload.data)
          const setCookies = new Map<string, string>()
          extractSetCookies(responseHeaders, setCookies)
          const value = stringField(data[field]) || (field === 'cookie_token' ? stringField(data.cookie_token_v2) || stringField(setCookies.get('cookie_token')) || stringField(setCookies.get('cookie_token_v2')) : '')
          if (!value) continue
          if (field === 'cookie_token' && stringField(data.uid) && stringField(data.uid) !== uid) continue
          cookies.set(field, value)
          resolved = true
          break
        } catch {
          context.signal.throwIfAborted()
        }
      }
    }
  }
  addAliases(cookies)
}

async function finalizeMiyousheCookies(context: ProviderContext, cookies: Map<string, string>, device: string): Promise<string> {
  cookies.delete('login_ticket')
  addAliases(cookies)
  if (!cookies.has('stoken_v2') || !cookies.has('mid')) {
    throw new ProviderError('扫码确认成功但缺少 stoken_v2 或配套 mid，请重新扫码')
  }
  await supplementTokensByStoken(context, cookies, device)
  const cookie = [...cookies.entries()].map(([k, v]) => `${k}=${v}`).join('; ')
  const deviceFp = await fetchMiyousheDeviceFp(context, device, cookie)
  if (deviceFp) {
    const stoken = cookies.get('stoken_v2') ?? cookies.get('stoken') ?? ''
    const mid = cookies.get('mid') ?? ''
    const uid = uidKeys.map(key => cookies.get(key)).find(Boolean) ?? ''
    if (stoken && mid && uid) {
      await registerMiyousheDevice(context, device, deviceFp, `stoken=${stoken}; mid=${mid}; stuid=${uid}`)
    }
  }
  const raw = deviceFp ? JSON.stringify({ cookie, deviceId: device, deviceFp }) : JSON.stringify({ cookie, deviceId: device })
  return miyousheProviders[0].validateCredential(raw)
}

export async function createMiyousheQrLogin(context: ProviderContext): Promise<MiyousheQrChallenge> {
  const device = randomUUID().toUpperCase()
  try {
    const payload = await readProviderJson(context, appCreateUrl, {
      method: 'POST',
      headers: appQrHeaders(context, device, '{}'),
      body: '{}',
    })
    if (isZeroRetcode(payload.retcode)) {
      const parsed = parseAppQrData(providerObject(payload.data))
      if (parsed) return { mode: 'app', ticket: parsed.ticket, qrUrl: parsed.qrUrl, device }
    }
  } catch {
    context.signal.throwIfAborted()
  }

  const payload = await readProviderJson(context, webCreateUrl, {
    method: 'POST',
    headers: webQrHeaders(device),
    body: '{}',
  })
  if (!isZeroRetcode(payload.retcode)) throw new ProviderError('创建米游社二维码失败，请稍后重试')
  const data = providerObject(payload.data)
  const qrUrl = stringField(data.url)
  const ticket = stringField(data.ticket)
  let parsedUrl: URL
  try { parsedUrl = new URL(qrUrl) } catch { throw new ProviderError('米游社二维码响应格式无效') }
  if (parsedUrl.protocol !== 'https:' || !ticket) throw new ProviderError('米游社二维码响应缺少必要字段')
  return { mode: 'web', ticket, qrUrl, device }
}

export async function pollMiyousheQrLogin(context: ProviderContext, challenge: MiyousheQrChallenge): Promise<QrPollResult> {
  if (challenge.mode === 'app') {
    const body = JSON.stringify({ ticket: challenge.ticket })
    const payload = await readProviderJson(context, appCheckUrl, {
      method: 'POST',
      headers: appQrHeaders(context, challenge.device, body),
      body,
    })
    const message = stringField(payload.message)
    if (!isZeroRetcode(payload.retcode)) {
      if (String(payload.retcode) === '-106' || isExpiredMessage(message)) {
        return { status: 'expired', message: '二维码已过期，请重新生成' }
      }
      throw new ProviderError('查询米游社扫码状态失败，请稍后重试')
    }
    const data = providerObject(payload.data)
    const status = stringField(data.status)
    if (status === 'Created' || status === 'Init') return { status: 'waiting' }
    if (status === 'Scanned') return { status: 'scanned' }
    if (status === 'Expired') return { status: 'expired', message: '二维码已过期，请重新生成' }
    if (status === 'Canceled') return { status: 'canceled', message: '登录已取消' }
    if (status !== 'Confirmed') throw new ProviderError('收到未知的米游社扫码状态')

    const cookies = new Map<string, string>()
    extractBodyCookies(data, cookies)
    return { status: 'confirmed', credential: await finalizeMiyousheCookies(context, cookies, challenge.device) }
  }

  const { payload, headers } = await readProviderJsonWithHeaders(context, webCheckUrl, {
    method: 'POST',
    headers: webQrHeaders(challenge.device),
    body: JSON.stringify({ ticket: challenge.ticket }),
  })
  const message = stringField(payload.message)
  if (!isZeroRetcode(payload.retcode)) {
    if (String(payload.retcode) === '-106' || isExpiredMessage(message)) {
      return { status: 'expired', message: '二维码已过期，请重新生成' }
    }
    throw new ProviderError('查询米游社扫码状态失败，请稍后重试')
  }
  const data = providerObject(payload.data)
  const status = stringField(data.status)
  if (!status || status === 'Expired') return { status: 'expired', message: '二维码已过期，请重新生成' }
  if (status === 'Created' || status === 'Init') return { status: 'waiting' }
  if (status === 'Scanned') return { status: 'scanned' }
  if (status === 'Canceled') return { status: 'canceled', message: '登录已取消' }
  if (status !== 'Confirmed') throw new ProviderError('收到未知的米游社扫码状态')

  const cookies = new Map<string, string>()
  extractSetCookies(headers, cookies)
  extractBodyCookies(data, cookies)
  addAliases(cookies)
  if (!cookies.has('stoken_v2')) await supplementStokenFromTicket(context, cookies)
  return { status: 'confirmed', credential: await finalizeMiyousheCookies(context, cookies, challenge.device) }
}
