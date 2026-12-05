import { createHash, randomUUID } from 'node:crypto'
import type { ProviderContext } from './provider.ts'

const resendDelay = 60_000
const maxSessions = 16
const maxAttempts = 5

export type SmsTarget = { id?: string; userId?: string; name: string }
export type SmsDevice = { devCode: string; distinctId?: string }
export type SmsProvider = {
  id: string
  title: string
  lifetime: number
  codeLength: readonly [number, number]
  device(): SmsDevice
  captcha(device: SmsDevice, context: ProviderContext): string | Promise<string>
  send(phone: string, verification: unknown, device: SmsDevice, captchaId: string, context: ProviderContext): Promise<void>
  login(phone: string, code: string, device: SmsDevice, context: ProviderContext): Promise<string>
}
type SavedCredential = { id: string; name: string }
type Session = {
  provider: SmsProvider
  target: SmsTarget
  phone: string
  device: SmsDevice
  captchaId: string
  expiresAt: number
  controller: AbortController
  expiry: ReturnType<typeof setTimeout>
  sent: boolean
  attempts: number
  busy: boolean
  credential?: string
}

export class CommunitySmsLogin {
  private readonly sessions = new Map<string, Session>()
  private readonly cooldowns = new Map<string, number>()
  private readonly pending = new Set<Promise<unknown>>()
  private readonly context: () => ProviderContext
  private readonly save: (channel: string, target: SmsTarget, credential: string, signal: AbortSignal) => Promise<SavedCredential>
  private starting = 0

  constructor(context: () => ProviderContext, save: CommunitySmsLogin['save']) {
    this.context = context
    this.save = save
  }

  async start(provider: SmsProvider, target: SmsTarget, phone: string) {
    if (!/^1[3-9]\d{9}$/u.test(phone)) throw new Error('请输入有效的中国大陆手机号')
    const context = this.context()
    context.signal.throwIfAborted()
    for (const [id, session] of this.sessions) if (session.expiresAt <= context.now.getTime()) this.cancel(id)
    if (this.sessions.size + this.starting >= maxSessions) throw new Error('短信登录会话过多，请稍后重试')
    const device = provider.device()
    this.starting++
    let captchaId: string
    try {
      captchaId = await this.track(Promise.resolve(provider.captcha(device, context)))
    } finally { this.starting-- }
    context.signal.throwIfAborted()
    const sessionId = randomUUID()
    const expiresAt = this.context().now.getTime() + provider.lifetime
    this.sessions.set(sessionId, {
      provider, target, phone, device, captchaId, expiresAt,
      controller: new AbortController(), expiry: setTimeout(() => this.cancel(sessionId), provider.lifetime).unref(),
      sent: false, attempts: 0, busy: false,
    })
    return { sessionId, captchaId, expiresAt: new Date(expiresAt).toISOString() }
  }

  private async track<T>(task: Promise<T>) {
    this.pending.add(task)
    try { return await task } finally { this.pending.delete(task) }
  }

  private async run<T>(id: string, action: (session: Session, context: ProviderContext) => Promise<T>) {
    const context = this.context()
    context.signal.throwIfAborted()
    const session = this.sessions.get(id)
    if (!session || session.expiresAt <= context.now.getTime()) {
      this.cancel(id)
      throw new Error('短信登录会话已失效，请重新开始')
    }
    if (session.busy) throw new Error('短信登录正在处理，请稍后重试')
    session.busy = true
    const signal = AbortSignal.any([context.signal, session.controller.signal])
    try { return await this.track(action(session, { ...context, signal })) } finally { session.busy = false }
  }

  send(id: string, verification: unknown) {
    return this.run(id, async (session, context) => {
      const now = context.now.getTime()
      const phoneKey = createHash('sha256').update(`${session.provider.id}:${session.phone}`).digest('hex')
      for (const [key, expiresAt] of this.cooldowns) if (expiresAt <= now) this.cooldowns.delete(key)
      const wait = this.cooldowns.get(phoneKey)
      if (wait) throw new Error(`短信发送太频繁，请 ${Math.ceil((wait - now) / 1000)} 秒后重试`)
      const deadline = now + resendDelay
      this.cooldowns.set(phoneKey, deadline)
      try {
        await session.provider.send(session.phone, verification, session.device, session.captchaId, context)
      } catch (error) {
        if (error instanceof InvalidSmsProof && this.cooldowns.get(phoneKey) === deadline) this.cooldowns.delete(phoneKey)
        throw error
      }
      context.signal.throwIfAborted()
      session.sent = true
      session.attempts = 0
      delete session.credential
      return { retryAfter: resendDelay / 1000 }
    })
  }

  login(id: string, code: string) {
    return this.run(id, async (session, context) => {
      if (!session.sent) throw new Error('请先发送短信验证码')
      const [minimum, maximum] = session.provider.codeLength
      if (!/^\d+$/u.test(code) || code.length < minimum || code.length > maximum) {
        throw new Error('请输入正确位数的短信验证码')
      }
      if (!session.credential) {
        if (session.attempts >= maxAttempts) throw new Error('验证码尝试次数已用完，请重新发送')
        session.attempts++
        session.credential = await session.provider.login(session.phone, code, session.device, context)
      }
      context.signal.throwIfAborted()
      const saved = await this.save(session.provider.id, session.target, session.credential, context.signal)
      this.cancel(id)
      return { credentialId: saved.id, credentialName: saved.name }
    })
  }

  cancel(id: string) {
    const session = this.sessions.get(id)
    if (!session) return
    this.sessions.delete(id)
    clearTimeout(session.expiry)
    session.controller.abort(new Error('短信登录已取消或过期，请重新开始'))
  }

  async close() {
    for (const id of this.sessions.keys()) this.cancel(id)
    this.cooldowns.clear()
    await Promise.allSettled(this.pending)
  }
}

export class InvalidSmsProof extends Error {}
