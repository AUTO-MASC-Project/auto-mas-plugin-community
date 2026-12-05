import { setTimeout as wait } from 'node:timers/promises'
import { ProviderError, providerObject as fields, readProviderJson, type CommunityProvider, type CommunitySignResult, type ProviderContext } from './provider.ts'

const origin = 'https://api-cloudgame.mihoyo.com/hk4e_cg_cn'
const walletPath = '/wallet/wallet/get'
const listPath = '/gamer/api/listNotifications?status=NotificationStatusUnread&type=NotificationTypePopup&is_sort=true'
const ackPath = '/gamer/api/ackNotification'

export type CloudResult = CommunitySignResult
type JsonObject = Record<string, unknown>

export function validateComboToken(input: string): string {
  const token = input.trim()
  if (!/^[\x21-\x7e]{20,4096}$/.test(token) || !/(?:^|;)ct=[^;]+(?:;|$)/.test(token) || !/(?:^|;)si=[^;]+(?:;|$)/.test(token)) {
    throw new Error('请输入云原神客户端已签名的完整 combo token')
  }
  return token
}

function reward(seconds: number) {
  const hours = Math.floor(seconds / 3600)
  const minutes = Math.floor((seconds % 3600) / 60)
  const remainder = seconds % 60
  return [hours && `${hours} 小时`, minutes && `${minutes} 分钟`, (remainder || !seconds) && `${remainder} 秒`].filter(Boolean).join(' ')
}

async function callCloud(context: ProviderContext, token: string, path: string, payload?: JsonObject) {
  const envelope = await readProviderJson(context, `${origin}${path}`, {
    method: payload ? 'POST' : 'GET', headers: { 'x-rpc-combo_token': token, ...(payload ? { 'content-type': 'application/json' } : {}) },
    body: payload && JSON.stringify(payload),
  })
  const data = fields(envelope.data)
  if (envelope.challenge || envelope.captcha || envelope.gt || data.challenge || data.captcha || data.gt) {
    throw new ProviderError('云原神要求安全验证，请在官方客户端完成', 'verification')
  }
  if ([-100, '-100', 10001, '10001'].includes(envelope.retcode as string | number)) {
    throw new ProviderError('云原神凭据已失效，请重新配置凭据', 'unavailable')
  }
  if (![0, '0', null, undefined].includes(envelope.retcode as string | number | null | undefined) || envelope.message !== 'OK') {
    throw new ProviderError('云原神拒绝请求，请在官方客户端检查账号状态')
  }
  return data
}

async function freeTime(context: ProviderContext, token: string) {
  const value = fields((await callCloud(context, token, walletPath)).free_time).free_time
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) throw new ProviderError('云原神钱包响应格式无效')
  return value
}

// Request methods and response fields follow the original AUTO-MAS Cloud Genshin provider.
export async function signInCloudGenshin(
  credential: string, signal: AbortSignal, request: typeof fetch = fetch,
  pause: (signal: AbortSignal) => Promise<void> = signal => wait(1000, undefined, { signal }),
): Promise<CloudResult> {
  try {
    const token = validateComboToken(credential)
    const context = { request, signal, now: new Date() }
    const before = await freeTime(context, token)
    const notices = (await callCloud(context, token, listPath)).list
    if (!Array.isArray(notices)) throw new Error('云原神签到通知响应格式无效')
    const ids = [...new Set(notices.map(notice => fields(notice).id).filter(id =>
      typeof id === 'string' && id.trim().length > 0 && id.length <= 256 || typeof id === 'number' && Number.isSafeInteger(id),
    ))]
    if (ids.length > 50) throw new Error('云原神通知数量异常，请在官方客户端检查')
    for (const id of ids) {
      await callCloud(context, token, ackPath, { id })
      await pause(signal)
    }
    const gainSeconds = Math.max(0, await freeTime(context, token) - before)
    return gainSeconds
      ? { status: 'success', gainSeconds, message: `新增 ${reward(gainSeconds)}` }
      : { status: 'already', gainSeconds, message: '今日未新增免费时长' }
  } catch (error) {
    if (signal.aborted) throw new Error('社区签到已取消')
    if (error instanceof ProviderError && error.status === 'verification') return { status: 'verification', message: error.message }
    return { status: 'failed', message: error instanceof Error ? error.message : '云原神签到失败' }
  }
}

export const cloudGenshinProvider: CommunityProvider = {
  id: 'cloud-genshin', title: '云原神', platform: '云原神', credentialHint: '填写官方客户端已签发的完整 combo token。',
  validateCredential: validateComboToken,
  sign: (target, context) => signInCloudGenshin(target.credential, context.signal, context.request, context.pause),
  async activity(target, context) {
    const seconds = await freeTime(context, validateComboToken(target.credential))
    return [{ label: '剩余免费时长', value: reward(seconds) }]
  },
}
