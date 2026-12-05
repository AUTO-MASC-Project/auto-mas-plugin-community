// Request compatibility is based on AUTO-MAS (AGPL-3.0-or-later), Kuro-autosignin,
// Kuro-API-Collection, Kuro_login and Yunzai-Kuro-Plugin. See AUTO-MAS's provider attribution.
import { createHash } from 'node:crypto'
import { ProviderError, providerObject, readProviderJson, type CommunityMetric, type CommunityProvider, type CommunitySignResult,
  type CommunityTarget, type DiscoveredCommunityRole, type ProviderContext } from './provider.ts'

const api = 'https://api.kurobbs.com'
const platform = '库街区'
const games = [{ id: '2', profile: 'kuro-punishing', title: '战双帕弥什' }, { id: '3', profile: 'kuro-wuthering', title: '鸣潮' }] as const

const field = (value: unknown) => typeof value === 'string' || typeof value === 'number' ? String(value).trim() : ''
const visible = /^[\x21-\x7e]{1,4096}$/u

function stableDevice(label: string, token: string) {
  const digest = createHash('md5').update(Buffer.from('6ba7b8119dad11d180b400c04fd430c8', 'hex')).update(`auto-mas:kuro:${label}:${token}`).digest()
  digest[6] = (digest[6] & 0x0f) | 0x30
  digest[8] = (digest[8] & 0x3f) | 0x80
  const value = digest.toString('hex')
  return `${value.slice(0, 8)}-${value.slice(8, 12)}-${value.slice(12, 16)}-${value.slice(16, 20)}-${value.slice(20)}`
}

function credential(input: string) {
  let data: Record<string, unknown>
  const raw = input.trim()
  try { data = raw.startsWith('{') ? providerObject(JSON.parse(raw)) : { token: raw } }
  catch { throw new ProviderError('库街区凭据 JSON 格式无效') }
  const token = field(data.token)
  if (!visible.test(token)) throw new ProviderError('请输入已授权的库街区 Token')
  const devCode = field(data.devCode) || stableDevice('devcode', token)
  const distinctId = field(data.distinctId) || stableDevice('distinct', token)
  if (!visible.test(devCode) || !visible.test(distinctId)) throw new ProviderError('库街区设备标识格式无效')
  return { token, devCode, distinctId }
}

export function validateKuroCredential(input: string) { return JSON.stringify(credential(input)) }

async function call(raw: string, path: string, form: Record<string, string>, context: ProviderContext,
  allowSigned = false): Promise<Record<string, unknown> & { already: boolean }> {
  const { token, devCode, distinctId } = credential(raw)
  const result = await readProviderJson(context, `${api}${path}`, { method: 'POST', body: new URLSearchParams(form), headers: {
    Accept: 'application/json', 'User-Agent': 'okhttp/3.11.0', source: 'android', osversion: 'Android', version: '2.2.0',
    versioncode: '2200', channelid: '1', lang: 'zh-Hans', countrycode: 'CN', token, devcode: devCode, distinct_id: distinctId,
    ...(/^\/(?:gamer\/widget\/|aki\/roleBox\/)/u.test(path) ? { version: '2.2.1', versioncode: '2210' } : {}),
    ...(path.startsWith('/encourage/') ? { Origin: 'https://web-static.kurobbs.com', 'X-Requested-With': 'com.kurogame.kjq' } : {}),
  } })
  const code = field(result.code)
  const message = field(result.msg ?? result.message)
  if ([401, 403, 429].includes(Number(code)) || /安全验证|风控|captcha|challenge|geetest/iu.test(message)) {
    throw new ProviderError('库街区要求安全验证或限制访问，请在官方客户端检查', 'verification')
  }
  if (code === '220' || code === '1513') throw new ProviderError('库街区凭据已失效，请重新配置', 'unavailable')
  if (allowSigned && code === '1511') return { ...result, already: true }
  if (code !== '200' || result.success === false) throw new ProviderError('库街区拒绝了请求，请在官方客户端核对账号状态')
  return { ...result, already: false }
}

async function identity(raw: string, context: ProviderContext) {
  const result = await call(raw, '/user/mineV2', {}, context)
  const data = providerObject(result.data)
  const mine = providerObject(data.mine)
  const userId = field(mine.userId ?? data.userId)
  if (!userId) throw new ProviderError('库街区未返回有效的用户信息')
  return { userId, name: field(mine.nickName ?? data.nickName) }
}

function roleRows(value: unknown): Record<string, unknown>[] {
  if (Array.isArray(value)) return value.flatMap(roleRows)
  const data = providerObject(value)
  if (field(data.roleId ?? data.role_id ?? data.roleID)) return [data]
  for (const key of ['roles', 'roleList', 'role_list', 'list', 'data', 'roleInfo', 'role']) {
    if (Object.hasOwn(data, key)) return roleRows(data[key])
  }
  return []
}

export async function discoverKuroRoles(raw: string, context: ProviderContext) {
  const { userId, name } = await identity(raw, context)
  const roles: DiscoveredCommunityRole[] = [{ profileId: 'kuro-community', roleUid: '', server: '', name: name ? `${name} · 社区打卡` : '库街区社区打卡' }]
  for (const game of games) {
    const result = await call(raw, '/user/role/findRoleList', { userId, gameId: game.id }, context)
    for (const row of roleRows(result.data)) {
      const reportedGame = field(row.gameId ?? row.game_id ?? row.gameID)
      const roleUid = field(row.roleId ?? row.role_id ?? row.roleID)
      const server = field(row.serverId ?? row.server_id)
      if ((reportedGame && reportedGame !== game.id) || !roleUid || !server) continue
      roles.push({ profileId: game.profile, roleUid, server, name: field(row.roleName ?? row.role_name) || game.title })
    }
  }
  return { roles }
}

const credentialHint = '填写本人已授权的库街区 Token，或含 token、devCode、distinctId 的凭据 JSON。'
const base = { platform, credentialHint, validateCredential: validateKuroCredential }
const gameMonth = new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Shanghai', month: '2-digit' })

function outcome(result: Awaited<ReturnType<typeof call>>): CommunitySignResult {
  const data = providerObject(result.data)
  const name = field(data.rewardName)
  const reward = name ? `${name} × ${field(data.rewardCnt) || '1'}` : ''
  return { status: result.already ? 'already' : 'success', message: [result.already ? '今天已签到' : '签到成功', reward].filter(Boolean).join(' · ') }
}

function count(value: unknown) {
  const raw = field(value)
  if (!/^\d{1,12}$/u.test(raw)) return undefined
  return Number(raw)
}

function progress(label: string, current: unknown, total: unknown, suffix = ''): CommunityMetric[] {
  const done = count(current)
  const maximum = count(total)
  return done === undefined || maximum === undefined || !maximum ? [] : [{ label, value: `${done} / ${maximum}${suffix}` }]
}

// Public widget format per Better-MAS-Tools and WutheringWavesUID's model definitions.
async function wavesActivity(target: CommunityTarget, context: ProviderContext): Promise<CommunityMetric[]> {
  if (!target.roleUid || !target.server) throw new ProviderError('请选择已同步的鸣潮角色')
  const form = { gameId: '3', roleId: target.roleUid, serverId: target.server }
  let data: Record<string, unknown>
  try {
    data = providerObject((await call(target.credential, '/gamer/widget/game3/refresh', { ...form, type: '1', sizeType: '2' }, context)).data)
    if (!Object.keys(data).length) throw new ProviderError('鸣潮没有返回完整便笺')
  } catch (error) {
    context.signal.throwIfAborted()
    if (!(error instanceof ProviderError) || error.status !== 'failed') throw error
    data = providerObject((await call(target.credential, '/gamer/widget/game3/getData', { ...form, type: '2', sizeType: '1' }, context)).data)
  }
  const energy = providerObject(data.energyData ?? data.actionData)
  const now = Math.floor(context.now.getTime() / 1000)
  const serverTime = count(data.serverTime)
  const fullTime = count(energy.refreshTimeStamp)
  const elapsed = fullTime && fullTime > 0 ? fullTime - (serverTime || now) : 0
  const current = count(energy.cur)
  const total = count(energy.total)
  const remaining = current !== undefined && total !== undefined && current < total && elapsed > 0
    ? ` · 约 ${Math.ceil(elapsed / 60)} 分钟回满` : ''
  const liveness = providerObject(data.livenessData)
  const rows = [...progress('结晶波片', energy.cur, energy.total, remaining), ...progress('每日活跃度', liveness.cur, liveness.total)]
  if (Array.isArray(data.battlePassData)) {
    for (const [index, row] of data.battlePassData.slice(0, 8).map(providerObject).entries()) {
      const name = field(row.name).replaceAll('经验', '进度').slice(0, 60) || `先约电台 ${index + 1}`
      rows.push(...progress(name, row.cur, row.total))
    }
  }
  try {
    const detail = providerObject((await call(target.credential, '/aki/roleBox/akiBox/baseData', form, context)).data)
    rows.push(...progress('周本剩余次数', detail.weeklyInstCount, detail.weeklyInstCountLimit),
      ...progress('结晶单质', detail.storeEnergy, detail.storeEnergyLimit),
      ...progress('千道门扉的异想', detail.rougeScore, detail.rougeScoreLimit))
  } catch (error) {
    context.signal.throwIfAborted()
    if (!rows.length) throw error
  }
  if (!rows.length) throw new ProviderError('鸣潮未返回可读取的便笺数据', 'unavailable')
  return rows
}

export const kuroProviders: readonly CommunityProvider[] = [
  { ...base, id: 'kuro-community', title: '库街区社区打卡', async sign(target, context) {
    const result = await call(target.credential, '/user/signIn', { gameId: '2' }, context, true)
    const data = providerObject(result.data)
    const gains = Array.isArray(data.gainVoList) ? data.gainVoList.map(providerObject) : []
    const coins = gains.filter(item => field(item.gainTyp) === '2').map(item => Number(item.gainValue)).filter(Number.isSafeInteger)
      .reduce((total, amount) => total + amount, 0)
    const status = outcome(result)
    return coins ? { ...status, message: `${status.message} · 库洛币 × ${coins}` } : status
  } },
  ...games.map(game => ({ ...base, id: game.profile, title: game.title, roleRequired: true, serverRequired: true,
    ...(game.id === '3' ? { activity: wavesActivity } : {}),
    serverHint: '填写库街区角色的区服 ID，或一键同步绑定角色。', async sign(target: CommunityTarget, context: ProviderContext) {
      const { userId } = await identity(target.credential, context)
      const result = await call(target.credential, '/encourage/signIn/v2', {
        userId, gameId: game.id, roleId: target.roleUid ?? '', serverId: target.server ?? '', reqMonth: gameMonth.format(context.now),
      }, context, true)
      return outcome(result)
    },
  })),
]
