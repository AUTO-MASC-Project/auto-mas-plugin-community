// Request compatibility follows the AGPL-3.0-or-later AUTO-MAS provider, with
// API references to zzstar101/taygedo-auto-attendance and Candy-QAQ/NTE-Auto-Sign.
import { createCipheriv, createHash, randomBytes } from 'node:crypto'
import { ProviderError, providerObject, readProviderJson, type CommunityProvider, type CommunityTarget,
  type DiscoveredCommunityRole, type ProviderContext } from './provider.ts'

const api = 'https://bbs-api.tajiduo.com'
const platform = '塔吉多'
const games = [
  { gameId: '1256', communityId: '1', id: 'taygedo-tower', title: '幻塔' },
  { gameId: '1289', communityId: '2', id: 'taygedo-nte', title: '异环' },
] as const
const sourceFields = {
  refreshToken: 'refresh_token', accessToken: 'access_token', uid: 'uid', deviceId: 'device_id',
  cloudToken: 'cloud_token', cloudUserId: 'cloud_user_id', cloudDeviceId: 'cloud_device_id',
} as const
type Credentials = { [K in keyof typeof sourceFields]?: string }

const field = (value: unknown) => typeof value === 'string' || typeof value === 'number' ? String(value).trim() : ''
const md5 = (value: string) => createHash('md5').update(value).digest('hex')
const laohuAppSigning = '89155cc4e8634ec5b1b6364013b23e3e'

function parseCredential(input: string): Credentials {
  let data: Record<string, unknown>
  const raw = input.trim()
  try { data = raw.startsWith('{') ? providerObject(JSON.parse(raw)) : { refreshToken: raw } }
  catch { throw new ProviderError('塔吉多凭据 JSON 格式无效') }
  const credential = Object.fromEntries(Object.entries(sourceFields)
    .map(([key, alias]) => [key, field(data[key] ?? data[alias])]).filter(([, value]) => value)) as Credentials
  if (Object.values(credential).some(value => !/^[\x21-\x7e]{1,4096}$/u.test(value))) throw new ProviderError('塔吉多凭据字段格式无效')
  if (Boolean(credential.cloudToken) !== Boolean(credential.cloudUserId)) throw new ProviderError('云异环凭据需要同时包含 cloudToken 和 cloudUserId')
  if (!credential.refreshToken && !credential.accessToken && !credential.cloudToken) throw new ProviderError('请填写本人已授权的塔吉多或云异环凭据')
  return credential
}

export function validateTaygedoCredential(input: string) { return JSON.stringify(parseCredential(input)) }

function device(credential: Credentials) {
  return credential.deviceId || credential.cloudDeviceId || createHash('sha256')
    .update(credential.refreshToken || credential.accessToken || credential.cloudUserId || '').digest('hex').slice(0, 32).toUpperCase()
}

function native(credential: Credentials, context: ProviderContext, token: string, version = '1.2.5') {
  const stamp = Math.floor(context.now.getTime() / 1000)
  const nonce = randomBytes(4).toString('hex')
  return { accept: 'application/json', authorization: token, deviceid: device(credential), appversion: version, platform: 'android',
    uid: credential.uid || '0', 'user-agent': 'okhttp/4.12.0',
    ...(version === '1.2.5' ? { ds: `${stamp},${nonce},${md5(`${stamp}${nonce}${version}pUds3dfMkl`)}` } : {}) }
}

function h5(token: string) {
  return { accept: 'application/json', authorization: token, origin: 'https://webstatic.tajiduo.com', referer: 'https://webstatic.tajiduo.com/' }
}

function check(response: Record<string, unknown>, step: string, signing = false) {
  const code = field(response.code)
  const message = field(response.msg ?? response.message)
  if (code === '0') return false
  if (signing && (code === '5052' || /已签到|已经签到|签到过|重复签到/u.test(message))) return true
  if (['22', '401', '402', '403', '4011'].includes(code)) throw new ProviderError('塔吉多凭据已失效，请重新配置', 'unavailable')
  if (code === '429' || /安全验证|风控|captcha/u.test(message)) throw new ProviderError('塔吉多要求安全验证或限制访问，请在官方客户端检查', 'verification')
  throw new ProviderError(`${step}失败，请在官方客户端核对账号状态`)
}

export async function refreshTaygedoCredential(raw: string, context: ProviderContext) {
  const credential = parseCredential(raw)
  if (!credential.refreshToken) throw new ProviderError('塔吉多凭据缺少可用于刷新会话的 refreshToken', 'unavailable')
  const result = await readProviderJson(context, `${api}/usercenter/api/refreshToken`, { method: 'POST',
    headers: { ...native(credential, context, credential.refreshToken), 'debug-uid': '3', 'content-type': 'application/x-www-form-urlencoded' },
  })
  check(result, '塔吉多凭据刷新')
  const response = providerObject(result.data)
  const accessToken = field(response.accessToken ?? response.access_token)
  const refreshToken = field(response.refreshToken ?? response.refresh_token)
  if (!accessToken || !refreshToken) throw new ProviderError('塔吉多未返回完整的刷新凭据')
  return validateTaygedoCredential(JSON.stringify({ ...credential, accessToken, refreshToken, uid: field(response.uid) || credential.uid, deviceId: device(credential) }))
}

// Password exchange protocol checked against Better-MAS-Tools d6de12d, app/tools/taygedo.py.
export async function loginTaygedoPassword(username: string, password: string, context: ProviderContext, previous?: string) {
  if (!username || username.length > 150 || !password || password.length > 512) throw new Error('请输入有效的塔吉多账号和密码')
  let previousDevice: string | undefined
  if (previous) {
    try { previousDevice = parseCredential(previous).deviceId } catch { /* A successful login can replace invalid old credentials. */ }
  }
  const deviceId = previousDevice || randomBytes(16).toString('hex').toUpperCase()
  const encrypt = (value: string) => {
    const cipher = createCipheriv('aes-128-ecb', Buffer.from(laohuAppSigning.slice(-16)), null)
    return Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]).toString('base64')
  }
  const fields = { adm: '', appId: '10550', bid: 'com.pwrd.htassistant', channelId: '1', deviceId,
    deviceModel: 'Pixel 6', deviceName: 'Pixel 6', deviceSys: '14', deviceType: 'Pixel 6', idfa: '', mac: '',
    sdkVersion: '4.327.0', t: String(context.now.getTime()), version: '17', username: encrypt(username), password: encrypt(password) }
  const signature = md5(Object.keys(fields).sort().map(key => fields[key as keyof typeof fields]).join('') + laohuAppSigning)
  const upstream = await readProviderJson(context, 'https://user.laohu.com/openApi/secureLogin', { method: 'POST',
    headers: { 'user-agent': 'LaohuSDK/4.327.0 (android os 14;mobile manufacturer Google; model Pixel 6)' },
    body: new URLSearchParams({ ...fields, sign: signature }),
  })
  check(upstream, '塔吉多账号密码登录')
  const account = providerObject(upstream.result)
  const cloudToken = field(account.token)
  const cloudUserId = field(account.userId)
  if (!cloudToken || !cloudUserId) throw new ProviderError('塔吉多未返回完整的登录凭据')
  const userCenter = await readProviderJson(context, `${api}/usercenter/api/login`, { method: 'POST', headers: native({ deviceId }, context, ''),
    body: new URLSearchParams({ token: cloudToken, userIdentity: cloudUserId, appId: '10551' }),
  })
  check(userCenter, '塔吉多用户中心登录')
  const result = providerObject(userCenter.data)
  const accessToken = field(result.accessToken)
  const refreshToken = field(result.refreshToken)
  const uid = field(result.uid)
  if (!accessToken || !refreshToken || !uid) throw new ProviderError('塔吉多用户中心未返回完整凭据')
  return validateTaygedoCredential(JSON.stringify({ accessToken, refreshToken, uid, deviceId, cloudToken, cloudUserId, cloudDeviceId: deviceId }))
}

function activeCredential(raw: string) {
  const credential = parseCredential(raw)
  if (!credential.accessToken) throw new ProviderError('塔吉多登录会话需要刷新', 'unavailable')
  return { ...credential, accessToken: credential.accessToken }
}

function roleRows(input: unknown, fallbackGameId = ''): Array<Record<string, unknown>> {
  if (Array.isArray(input)) return input.flatMap(item => roleRows(item, fallbackGameId))
  const row = providerObject(input)
  const gameId = field(row.gameId ?? row.game_id ?? row.gameID) || fallbackGameId
  const roleId = field(row.roleId ?? row.role_id ?? row.roleID)
  if (roleId) return [{ ...row, gameId, roleId }]
  return ['roles', 'roleList', 'cards', 'list', 'data', 'bindRoleInfo', 'roleInfo', 'role'].flatMap(key =>
    Object.hasOwn(row, key) ? roleRows(row[key], gameId) : [])
}

export async function discoverTaygedoRoles(raw: string, context: ProviderContext) {
  const credential = parseCredential(raw)
  const roles: DiscoveredCommunityRole[] = []
  if (credential.cloudToken) roles.push({ profileId: 'taygedo-cloud', roleUid: '', server: '', name: '云异环' })
  if (!credential.accessToken && !credential.refreshToken) return { roles }
  const { accessToken, uid } = activeCredential(raw)
  const header = native(credential, context, accessToken)
  let records: Array<Record<string, unknown>> = []
  try {
    const url = new URL(`${api}/apihub/api/getGameRecordCard`)
    url.searchParams.set('uid', uid || '0')
    const cards = await readProviderJson(context, url, { headers: header })
    check(cards, '获取塔吉多角色卡')
    records = roleRows(cards.data)
  } catch (error) {
    if (!(error instanceof ProviderError) || error.status !== 'failed') throw error
  }
  for (const game of games) {
    let bound = records.filter(role => field(role.gameId) === game.gameId)
    if (!bound.length) {
      const url = new URL(`${api}/usercenter/api/v2/getGameRoles`)
      url.searchParams.set('gameId', game.gameId)
      const reply = await readProviderJson(context, url, { headers: native(credential, context, accessToken, '1.1.0') })
      check(reply, `获取${game.title}角色`)
      bound = roleRows(reply.data, game.gameId).filter(role => field(role.gameId) === game.gameId)
    }
    if (!bound.length) continue
    roles.push({ profileId: `${game.id}-community`, roleUid: '', server: '', name: `${game.title}社区签到` })
    for (const role of bound) roles.push({ profileId: game.id, roleUid: field(role.roleId), server: '', name: field(role.roleName ?? role.nickname ?? role.name) || game.title })
  }
  return { roles }
}

function signResult(response: Record<string, unknown>, step: string) {
  const already = check(response, step, true)
  const data = providerObject(response.data)
  const reward = field(data.rewardName ?? data.goodsName)
  return { status: already ? 'already' as const : 'success' as const,
    message: [already ? '今天已签到' : '签到成功', reward].filter(Boolean).join(' · ') }
}

async function cloudActivity(target: CommunityTarget, context: ProviderContext) {
  const configured = parseCredential(target.credential)
  if (!configured.cloudToken || !configured.cloudUserId) throw new ProviderError('请配置已授权的云异环凭据', 'unavailable')
  const body: Record<string, string> = {
    appId: '10597', deviceId: configured.cloudDeviceId || device(configured), deviceType: 'Pixel 8', deviceName: 'Pixel 8',
    t: String(Math.floor(context.now.getTime() / 1000)), channelId: '9', deviceModel: 'Pixel 8', deviceSys: '14', version: '1.1.0',
    sdkVersion: '1.34.0', network: 'wifi', bid: 'com.pwrd.cloud.yh.laohu', provider: '0', idfa: '', userId: configured.cloudUserId,
    token: configured.cloudToken,
  }
  body.sign = md5(`${Object.keys(body).sort().map(key => body[key]).join('')}f1b7f11fc3774f898e387368cce4da04`)
  const response = await readProviderJson(context, 'https://user.laohu.com/cloud/game/getUserInfo', {
    method: 'POST', headers: { 'user-agent': 'okhttp/3.12.1' }, body: new URLSearchParams(body),
  })
  check(response, '查询云异环时长')
  const result = providerObject(response.result)
  const value = field(result.remainedDuration)
  if (!/^\d+$/u.test(value)) throw new ProviderError('云异环未返回有效的剩余时长')
  const minutes = Number(value)
  if (!Number.isSafeInteger(minutes)) throw new ProviderError('云异环时长数值无效')
  const daily = field(result.perDayFirstLoginGiveDuration)
  return [{ label: '剩余时长', value: `${minutes} 分钟` },
    ...(/^\d+$/u.test(daily) ? [{ label: '每日首登时长', value: `${daily} 分钟` }] : [])]
}

const credentialHint = '填写本人已授权的 refreshToken，或包含 accessToken、refreshToken、uid、deviceId 的 JSON。云异环可附加 cloudToken 和 cloudUserId。'
const base = { platform, credentialHint, validateCredential: validateTaygedoCredential }

export const taygedoProviders: readonly CommunityProvider[] = [
  ...games.flatMap(game => [
    { ...base, id: `${game.id}-community`, title: `${game.title}社区签到`, refreshCredential: refreshTaygedoCredential,
      async sign(target: CommunityTarget, context: ProviderContext) {
        const credential = activeCredential(target.credential)
        const result = await readProviderJson(context, `${api}/apihub/api/signin`, { method: 'POST',
          headers: native(credential, context, credential.accessToken), body: new URLSearchParams({ communityId: game.communityId }) })
        return signResult(result, `${game.title}社区签到`)
      },
    },
    { ...base, id: game.id, title: game.title, roleRequired: true, refreshCredential: refreshTaygedoCredential,
      async sign(target: CommunityTarget, context: ProviderContext) {
        const credential = activeCredential(target.credential)
        const result = await readProviderJson(context, `${api}/apihub/awapi/sign`, { method: 'POST', headers: h5(credential.accessToken),
          body: new URLSearchParams({ gameId: game.gameId, roleId: target.roleUid ?? '' }) })
        return signResult(result, `${game.title}游戏签到`)
      },
    },
  ]),
  { ...base, platform: '云异环', id: 'taygedo-cloud', title: '云异环', supportsSign: false, activity: cloudActivity,
    async sign() { throw new ProviderError('云异环仅提供剩余时长查询') } },
]
