// SPDX-License-Identifier: AGPL-3.0-or-later
// Adapted from Better-MAS-Tools d6de12d, app/tools/jiaojiaojiao.py (AGPL-3.0-or-later),
// which credits ZEROPOINTIX/5-in-1-auto-checkin (bcd56d3 and 22c85ec) and pa001024/dna-builder (MIT).
import { constants, createHash, createPublicKey, publicEncrypt, randomBytes, randomInt } from 'node:crypto'
import { ProviderError, providerObject, readProviderJson, type CommunityProvider, type CommunitySignResult, type ProviderContext } from './provider.ts'
import { InvalidSmsProof, type SmsProvider } from './sms-login.ts'

const origin = 'https://dnabbs-api.yingxiong.com'
const platform = '皎皎角'
const gameId = '268'
const androidCaptcha = '114d4e96cc4536050c7efaeb7e4f3c8c'
const ascii = /^[\x21-\x7e]{1,4096}$/u
const idPattern = /^[1-9][0-9]{0,23}$/u
const isAlready = /已签到|已经签到|已签过|重复签到/u
const isUnauthorized = /登录已过期|登录失效|请先登录|身份校验失败|token失效/iu
const text = (value: unknown) => typeof value === 'string' ? value.trim() : ''
const scalar = (value: unknown) => typeof value === 'number' && Number.isFinite(value) ? String(value) : text(value)
type Credential = { token: string; devCode: string; refreshToken: string; channel: 'android' | 'ios' }

function object(value: unknown) {
  if (typeof value === 'string') {
    try { return providerObject(JSON.parse(value)) } catch { return {} }
  }
  return providerObject(value)
}

function validated(data: Record<string, unknown>, devCode: string, channel: string): Credential {
  const token = text(data.token) || text(data.accessToken)
  const refreshToken = text(data.refreshToken) || text(data.refresh_token)
  if (!(channel === 'android' || channel === 'ios')) throw new ProviderError('皎皎角凭据需要使用 Android 或 iOS 登录会话')
  if (!ascii.test(token) || !ascii.test(devCode) || devCode.length > 128 || (refreshToken && !ascii.test(refreshToken))) {
    throw new ProviderError('皎皎角凭据缺少可用的 Token 或设备标识')
  }
  return { token, devCode, refreshToken, channel }
}

function credential(raw: string) {
  const data = object(raw)
  return validated(data, text(data.devCode) || text(data.dev_code), text(data.channel) || 'android')
}

function swap(value: string, pairs: readonly (readonly [number, number])[]) {
  const chars = [...value]
  for (const [first, second] of pairs) [chars[first], chars[second]] = [chars[second], chars[first]]
  return chars.join('')
}

function randomFrom(length: number, alphabet: string) {
  return Array.from({ length }, () => alphabet[randomInt(alphabet.length)]).join('')
}

function signingHeaders(key: ReturnType<typeof createPublicKey>, form: Record<string, string>, token: string, now: Date) {
  const nonce = randomFrom(30, '0123456789')
  const session = randomFrom(16, 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789')
  const fields = { ...form, sa: nonce, token }
  const values = Object.entries(fields).sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0)
    .filter(([, value]) => value).map(([name, value]) => `${name}=${value}`)
  const checksum = createHash('md5').update([...values, session].join('&')).digest('hex').toUpperCase()
  const shuffled = swap(checksum, [[1, 13], [5, 17], [7, 23]])
  const encoded = [...shuffled].map((char, index) => `@${char.charCodeAt(0) + session.charCodeAt(index % session.length)}`).join('')
  const encrypted = publicEncrypt({ key, padding: constants.RSA_PKCS1_PADDING }, Buffer.from(session)).toString('base64')
  const stamp = String(now.getTime())
  const seed = swap(nonce, [[1, 17], [9, 20], [15, 16], [22, 27]])
  return { tn: `${encrypted},${encoded}`, sa: `${seed.slice(0, 8)}${stamp.slice(0, 5)}${seed.slice(8, 16)}${stamp.slice(5, 10)}${seed.slice(16, 22)}${stamp.slice(10)}${seed.slice(22)}` }
}

function readPublicKey(value: unknown) {
  const encoded = text(value)
  if (!/^[A-Za-z0-9+/]{128,2048}={0,2}$/u.test(encoded)) throw new ProviderError('皎皎角未返回可用的请求公钥')
  const der = Buffer.from(encoded, 'base64')
  let key: ReturnType<typeof createPublicKey>
  try {
    try { key = createPublicKey({ key: der, format: 'der', type: 'spki' }) }
    catch { key = createPublicKey({ key: der, format: 'der', type: 'pkcs1' }) }
    if (key.asymmetricKeyType === 'rsa') return key
  } catch { /* Reject malformed provider keys. */ }
  throw new ProviderError('皎皎角未返回可用的请求公钥')
}

function client(context: ProviderContext, devCode: string, channel: Credential['channel'], token = '') {
  let key: ReturnType<typeof createPublicKey> | undefined
  const headers = { Accept: 'application/json', countrycode: 'CN', source: channel, version: '1.3.2', versioncode: '12',
    lang: 'zh-Hans', devCode, 'User-Agent': channel === 'android' ? 'okhttp/3.10.0' : 'DoubleHelix/3 CFNetwork/3860.300.31 Darwin/25.2.0' }

  async function request(path: string, form: Record<string, string>, signed = true, already = false, failure = '皎皎角请求失败'):
  Promise<{ data: Record<string, unknown>; already: boolean }> {
    if (signed && !key) key = readPublicKey((await request('/config/getRsaPublicKey', {}, false)).data.key)
    let response: Record<string, unknown>
    try {
      response = await readProviderJson(context, `${origin}${path}`, { method: 'POST', body: new URLSearchParams(form), headers: {
        ...headers, ...(token ? { token } : {}), ...(signed && key ? signingHeaders(key, form, token, context.now) : {}),
      } })
    } catch (error) {
      context.signal.throwIfAborted()
      if (token && error instanceof ProviderError && error.status === 'unavailable') {
        throw new ProviderError('皎皎角会话已失效，请重新绑定', 'unavailable')
      }
      if (error instanceof ProviderError && error.status === 'verification') throw error
      throw new ProviderError(`${failure}，请稍后重试`)
    }
    const code = scalar(response.code)
    const message = text(response.msg ?? response.message)
    if (token && (code === '401' || code === '1009' || isUnauthorized.test(message))) {
      throw new ProviderError('皎皎角会话已失效，请重新绑定', 'unavailable')
    }
    if (already && isAlready.test(message)) return { data: {}, already: true }
    if (code === '0' || code === '200' || (!code && response.success === true)) return { data: object(response.data), already: false }
    const suffix = /^\d{1,6}$/u.test(code) ? `（${code}）` : ''
    throw new ProviderError(`${failure}${suffix}`)
  }
  return request
}

export const jiaojiaojiaoSmsProvider: SmsProvider = {
  id: 'jiaojiaojiao', title: platform, lifetime: 5 * 60_000, codeLength: [4, 8],
  device: () => ({ devCode: `2${randomBytes(16).toString('hex')}` }),
  async captcha(device, context) {
    const { data } = await client(context, device.devCode, 'android')('/config/switchAll', {}, false)
    const id = text(data.captcha)
    return /^[\w-]{8,128}$/u.test(id) ? id : androidCaptcha
  },
  async send(phone, verification, device, _captchaId, context) {
    const proof = providerObject(verification)
    const serialized = JSON.stringify(proof)
    if (serialized === '{}' || serialized.length > 16_384) throw new InvalidSmsProof('请先完成皎皎角人机验证')
    await client(context, device.devCode, 'android')('/user/getSmsCode', { mobile: phone, vJson: serialized, isCaptcha: '1' }, true, false,
      '皎皎角短信发送失败，请重新完成人机验证')
  },
  async login(phone, code, device, context) {
    const { data } = await client(context, device.devCode, 'android')('/user/sdkLogin', { mobile: phone, code, gameList: gameId, loginType: '1' }, true, false,
      '皎皎角登录失败，请检查短信验证码')
    const saved = validated(data, device.devCode, 'android')
    await client(context, saved.devCode, saved.channel, saved.token)('/user/login/log', {}, false)
    return JSON.stringify(saved)
  },
}

async function refreshCredential(raw: string, context: ProviderContext) {
  const current = credential(raw)
  if (!current.refreshToken) throw new ProviderError('皎皎角会话已失效，请重新绑定', 'unavailable')
  const send = client(context, current.devCode, current.channel, current.token)
  const { data } = await send('/user/refreshToken', { refreshToken: current.refreshToken }, true, false, '皎皎角续期失败，请重新绑定')
  return JSON.stringify(validated({ ...data, refreshToken: text(data.refreshToken) || text(data.refresh_token) || current.refreshToken }, current.devCode, current.channel))
}

async function gameSign(raw: string, context: ProviderContext): Promise<CommunitySignResult> {
  const session = credential(raw)
  const send = client(context, session.devCode, session.channel, session.token)
  const { data } = await send('/encourage/signin/show', { gameId })
  if (data.todaySignin === true || /^(?:1|true)$/iu.test(scalar(data.todaySignin))) return { status: 'already', message: '今天已签到' }
  const day = scalar(data.signinTime ?? 0)
  const periodId = scalar(object(data.period).id)
  if (!Array.isArray(data.dayAward) || !/^\d{1,5}$/u.test(day) || !idPattern.test(periodId)) throw new ProviderError('皎皎角游戏签到日历不完整')
  const award = data.dayAward.map(providerObject).find(item => scalar(item.dayInPeriod) === String(Number(day) + 1))
  const dayAwardId = scalar(award?.id)
  if (!award || !idPattern.test(dayAwardId)) throw new ProviderError('皎皎角游戏签到日历缺少今日奖励')
  const outcome = await send('/encourage/signin/signin', { dayAwardId, periodId, signinType: '1' }, true, true, '皎皎角游戏签到失败')
  if (outcome.already) return { status: 'already', message: '今天已签到' }
  const name = text(award.awardName).slice(0, 80)
  const count = scalar(award.awardNum)
  return { status: 'success', message: name ? `签到成功 · ${name}${/^\d{1,8}$/u.test(count) ? ` × ${count}` : ''}` : '签到成功' }
}

const base = { platform, credentialHint: '支持短信登录，或填写已授权的皎皎角 App 凭据 JSON。',
  validateCredential: (raw: string) => JSON.stringify(credential(raw)), refreshCredential }

export const jiaojiaojiaoProviders: readonly CommunityProvider[] = [
  { ...base, id: 'jiaojiaojiao-community', title: '皎皎角社区签到', async sign(target, context) {
    const session = credential(target.credential)
    const result = await client(context, session.devCode, session.channel, session.token)('/user/signIn', { gameId }, true, true, '皎皎角社区签到失败')
    return result.already ? { status: 'already', message: '今天已签到' } : { status: 'success', message: '签到成功' }
  } },
  { ...base, id: 'jiaojiaojiao-double-helix', title: '二重螺旋', sign: (target, context) => gameSign(target.credential, context) },
]

export async function discoverJiaojiaojiaoRoles(raw: string) {
  credential(raw)
  return { roles: jiaojiaojiaoProviders.map(profile => ({ profileId: profile.id, roleUid: '', server: '', name: profile.title })) }
}
