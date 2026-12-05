import { createHash, randomInt, randomUUID } from 'node:crypto'
import { setTimeout as pause } from 'node:timers/promises'
import { miyousheMissionHeaders } from './miyoushe.ts'
import { ProviderError, providerObject, readProviderJson, type ProviderContext } from './provider.ts'

// Protocol reference: Better-MAS-Tools app/tools/miyoushe_bbs.py (AGPL-3.0-or-later).
const taskNames = ['continuous_sign', 'view_post_0', 'post_up_0', 'share_post_0'] as const
type Task = typeof taskNames[number]
const proofFields = ['geetest_challenge', 'geetest_validate', 'geetest_seccode'] as const
const challengeTTL = 5 * 60 * 1000
const challengesLimit = 16

type Challenge = { credentialId: string; revision: string; expires: number }
type Verify = { sessionId: string; proof: unknown }
export type MissionResult = { status: 'completed' | 'partial' | 'already'; message: string }
  | { status: 'verification'; message: string; sessionId: string; gt: string; challenge: string }

function count(value: unknown) {
  if (typeof value === 'string' && /^\d{1,9}$/.test(value)) return Number(value)
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined
}

function remaining(definitions: unknown[], states: unknown[]) {
  const progress = new Map(states.map(item => {
    const row = providerObject(item)
    return [row.mission_key, row] as const
  }))
  const needed = new Map<Task, number>()
  for (const item of definitions.map(providerObject)) {
    const key = taskNames.find(value => item.mission_key === value)
    if (!key) continue
    const goal = count(item.threshold)
    if (!goal || goal > 20) throw new ProviderError('米游币任务目标异常')
    const current = progress.get(key)
    const finished = count(current?.happened_times) ?? 0
    needed.set(key, current?.is_get_award === true || current?.is_get_award === 1 ? 0 : Math.max(0, goal - finished))
  }
  if (!needed.size) throw new ProviderError('未取得可识别的米游币任务')
  return needed
}

class VerificationRequired extends Error {
  readonly gt: string
  readonly challenge: string

  constructor(gt: string, challenge: string) {
    super('需要完成人机验证')
    this.gt = gt
    this.challenge = challenge
  }
}

async function run(secret: string, context: ProviderContext, proof?: unknown): Promise<MissionResult> {
  const headers = new Headers({
    ...miyousheMissionHeaders(secret),
    'x-rpc-app_version': '2.117.0',
    'x-rpc-client_type': '2',
    'x-rpc-channel': 'miyousheluodi',
    'x-rpc-sys_version': '12',
    'x-rpc-device_name': 'Xiaomi MI 6',
    'x-rpc-device_model': 'Mi 6',
    'user-agent': 'okhttp/4.9.3',
    referer: 'https://app.mihoyo.com',
    'content-type': 'application/json; charset=UTF-8',
  })
  async function request(path: string, payload?: Record<string, unknown>, detectVerification = true): Promise<Record<string, unknown>> {
    const timestamp = Math.floor(Date.now() / 1000)
    const nonce = randomInt(100001, 200001)
    const body = payload ? JSON.stringify(payload) : undefined
    const salt = body ? 't0qEgfub6cvueAPgR5m9aQWWVciEer7v' : '9c7b896d7483e9070b27c55f1959c4d5'
    const raw = `salt=${salt}&t=${timestamp}&r=${nonce}${body ? `&b=${body}&q=` : ''}`
    headers.set('ds', `${timestamp},${nonce},${createHash('md5').update(raw).digest('hex')}`)
    const response = await readProviderJson(context, `https://bbs-api.miyoushe.com${path}`,
      { headers, method: body ? 'POST' : 'GET', body })
    const code = count(response.retcode)
    if (code === 1034 && detectVerification) {
      headers.delete('x-rpc-challenge')
      const { gt, challenge } = await request('/misc/api/createVerification?is_high=true', undefined, false)
      if (typeof gt === 'string' && /^[0-9a-f]{32}$/i.test(gt)
        && typeof challenge === 'string' && /^[\w-]{24,128}$/.test(challenge)) throw new VerificationRequired(gt, challenge)
      throw new ProviderError('米游社暂时无法发起人机验证，请稍后重试')
    }
    if (code !== 0 && !(code === 1008 && path === '/apihub/app/api/signIn')) {
      const display = typeof response.retcode === 'number' && Number.isSafeInteger(response.retcode) ? response.retcode : code ?? '未知'
      throw new ProviderError(`米游币请求未完成（业务码 ${display}）`)
    }
    return providerObject(response.data)
  }

  if (proof !== undefined) {
    const fields = providerObject(proof)
    const payload: Record<string, string> = {}
    for (const key of proofFields) {
      const value = fields[key]
      if (typeof value !== 'string' || !/^[\w|.-]{1,512}$/.test(value)) throw new ProviderError('请完成人机验证后继续')
      payload[key] = value
    }
    const { challenge } = await request('/misc/api/verifyVerification', payload, false)
    if (typeof challenge !== 'string' || !/^[\w|.-]{1,512}$/.test(challenge)) throw new ProviderError('米游社未确认验证结果，请重新发起任务')
    headers.set('x-rpc-challenge', challenge)
  }

  const states = '/apihub/wapi/getUserMissionsState?point_sn=myb'
  const { missions } = await request('/apihub/wapi/getMissions?point_sn=myb')
  const before = await request(states)
  if (!Array.isArray(missions) || !Array.isArray(before.states)) throw new ProviderError('未取得完整的米游币任务状态')
  const needed = remaining(missions, before.states)
  if (![...needed.values()].some(Boolean)) return { status: 'already', message: '今日米游币任务已完成' }
  const wait = () => context.pause?.(context.signal) ?? pause(1000, undefined, { signal: context.signal })
  for (const gids of ['2', '5', '6', '8'].slice(0, needed.get('continuous_sign') ?? 0)) {
    await request('/apihub/app/api/signIn', { gids })
    await wait()
  }
  const postTasks = taskNames.slice(1)
  if (postTasks.some(key => needed.get(key))) {
    const feed = await request('/post/api/feeds/posts?fresh_action=1&gids=2&is_first_initialize=false&last_id=')
    if (!Array.isArray(feed.list)) throw new ProviderError('未取得米游币任务所需的文章列表')
    const posts = new Map<string, number | undefined>()
    for (const item of feed.list.map(providerObject)) {
      const rawId = providerObject(item.post).post_id
      const id = typeof rawId === 'string' ? rawId : count(rawId)?.toString()
      if (id && /^\d{1,25}$/.test(id)) posts.set(id, count(providerObject(item.self_operation).attitude))
    }
    for (const key of postTasks) {
      const candidates = [...posts].filter(([, attitude]) => key !== 'post_up_0' || attitude === 0)
      for (const [postId] of candidates.slice(0, needed.get(key) ?? 0)) {
        if (key === 'view_post_0') await request(`/post/api/getPostFull?post_id=${postId}`)
        else if (key === 'post_up_0') await request('/post/api/post/upvote', { post_id: postId, is_cancel: false })
        else await request(`/apihub/api/getShareConf?entity_id=${postId}&entity_type=1`)
        await wait()
      }
    }
  }
  const after = await request(states)
  if (!Array.isArray(after.states)) throw new ProviderError('未取得执行后的进度，请稍后重试')
  const completed = ![...remaining(missions, after.states).values()].some(Boolean)
  const points = Math.max(0, (count(after.already_received_points) ?? 0) - (count(before.already_received_points) ?? 0))
  return { status: completed ? 'completed' : 'partial',
    message: `本次新增 ${points} 米游币，${completed ? '今日任务全部完成' : '部分任务尚未完成'}` }
}

export class MiyousheMissions {
  private readonly challenges = new Map<string, Challenge>()

  cancel(credentialId: string, sessionId?: string) {
    for (const [id, challenge] of this.challenges) {
      if (challenge.credentialId === credentialId && (!sessionId || id === sessionId)) this.challenges.delete(id)
    }
  }

  async execute(credentialId: string, revision: string, secret: string, context: ProviderContext, verify?: Verify): Promise<MissionResult> {
    for (const [id, item] of this.challenges) if (item.expires <= Date.now()) this.challenges.delete(id)
    if (verify) {
      const item = this.challenges.get(verify.sessionId)
      if (!item || item.credentialId !== credentialId || item.revision !== revision) throw new ProviderError('验证已过期，请重新发起米游币任务')
    }
    this.cancel(credentialId)
    try { return await run(secret, context, verify ? providerObject(verify.proof) : undefined) }
    catch (error) {
      if (!(error instanceof VerificationRequired)) throw error
      if (this.challenges.size >= challengesLimit) this.challenges.delete(this.challenges.keys().next().value!)
      const sessionId = randomUUID()
      this.challenges.set(sessionId, { credentialId, revision, expires: Date.now() + challengeTTL })
      return { status: 'verification', message: '请完成人机验证以继续任务', sessionId, gt: error.gt, challenge: error.challenge }
    }
  }
}
