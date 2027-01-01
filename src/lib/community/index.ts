import { createHash, randomUUID } from 'node:crypto'
import type { Context } from 'cordis'
import { errorText, type SystemLogger } from '@auto-mas/plugin-sdk/server/logging'
import { database, type Feature } from '@auto-mas/plugin-sdk/server/features'
import type { NoticeLevel, NotificationService, SourceNotice } from '@auto-mas/plugin-sdk/server/notifications/service'
import { network } from '@auto-mas/plugin-sdk/server/network'
import { Schema } from '@auto-mas/plugin-sdk/server/schema'
import type { DatabaseMirror, DatabaseTransaction, MasDatabase, Row } from '@auto-mas/plugin-sdk/server/database'
import { cloudGenshinProvider } from './cloud-genshin.ts'
import { ArknightsGacha } from './arknights-gacha.ts'
import { CommunityCalendar } from './calendar.ts'
import { EndfieldWiki } from './endfield-wiki.ts'
import { GachaArchive } from './gacha-archive.ts'
import { fetchGachaLink } from './gacha-links.ts'
import { discoverJiaojiaojiaoRoles, jiaojiaojiaoProviders, jiaojiaojiaoSmsProvider } from './jiaojiaojiao.ts'
import { MiyousheMissions, type MissionResult } from './miyoushe-missions.ts'
import { createMiyousheQrLogin, pollMiyousheQrLogin, type MiyousheQrChallenge } from './miyoushe-qr.ts'
import { discoverMiyousheRoles, miyousheProviders } from './miyoushe.ts'
import { kuroSmsProvider } from './kuro-sms.ts'
import { discoverKuroRoles, kuroProviders } from './kuro.ts'
import { communityPages } from './pages.ts'
import { ProviderError, signLabels, type CommunityMetric, type CommunityProvider, type CommunitySignResult,
  type DiscoveredCommunityRole, type ProviderContext } from './provider.ts'
import { renderQrSvgDataUrl } from '@auto-mas/plugin-sdk/server/community/qrcode'
import { createSklandQrLogin, pollSklandQrLogin, type SklandQrChallenge } from './skland-qr.ts'
import { discoverSklandRoles, sklandProviders } from './skland.ts'
import { CommunitySmsLogin, type SmsTarget } from './sms-login.ts'
import { discoverTaygedoRoles, loginTaygedoPassword, refreshTaygedoCredential, taygedoProviders } from './taygedo.ts'
import { CredentialVault, type EncryptedCredential } from '@auto-mas/plugin-sdk/server/community/vault'

const accountTable = 'community-accounts'
const userTable = 'community-users'
const credentialTable = 'community-credentials'
const settingsTable = 'community-settings'
const credentialOrderKey = 'credential-order'
const resultTable = 'community-results'
const activityTable = 'community-activity'
const activityLabels = { success: '已获取', failed: '查询失败', verification: '需要验证', unavailable: '暂不可用' }
type Discovery = { roles: DiscoveredCommunityRole[]; updatedCredential?: string }
const Config = Schema.object({
  arknightsGacha: Schema.boolean().default(false).description('在游戏社区启用明日方舟寻访记录'),
  signOnStartup: Schema.boolean().default(false).description('后端启动时签到已启用的社区账号'),
})
type Channel = {
  id: string
  title: string
  credentialHint: string
  profiles: readonly CommunityProvider[]
  discover?(secret: string, context: ProviderContext): Promise<Discovery>
  refreshCredential?: NonNullable<CommunityProvider['refreshCredential']>
}
const availableChannels: readonly Channel[] = [
  { id: 'cloud-genshin', title: '云原神', credentialHint: cloudGenshinProvider.credentialHint, profiles: [cloudGenshinProvider] },
  { id: 'miyoushe', title: '米游社', credentialHint: miyousheProviders[0].credentialHint, profiles: miyousheProviders, discover: discoverMiyousheRoles },
  { id: 'skland', title: '森空岛', credentialHint: '提供已授权森空岛会话的 cred、signToken、dId（JSON）。', profiles: sklandProviders, discover: discoverSklandRoles },
  { id: 'kuro', title: '库街区', credentialHint: kuroProviders[0].credentialHint, profiles: kuroProviders, discover: discoverKuroRoles },
  { id: 'jiaojiaojiao', title: '皎皎角', credentialHint: jiaojiaojiaoProviders[0].credentialHint, profiles: jiaojiaojiaoProviders, discover: discoverJiaojiaojiaoRoles },
  { id: 'taygedo', title: '塔吉多', credentialHint: taygedoProviders[0].credentialHint, profiles: taygedoProviders,
    discover: discoverTaygedoRoles, refreshCredential: refreshTaygedoCredential },
]
const channelsById = new Map<string, Channel>(availableChannels.map(channel => [channel.id, channel]))
const channelsByProfile = new Map(availableChannels.flatMap(channel => channel.profiles.map(profile => [profile.id, channel] as const)))
const availableProfiles = availableChannels.flatMap(channel => channel.profiles)
const profilesById = new Map(availableProfiles.map(profile => [profile.id, profile]))
const smsProviders = new Map([kuroSmsProvider, jiaojiaojiaoSmsProvider].map(provider => [provider.id, provider]))
const shanghai = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
})
type CommunityUser = Row & { name: string }
type Credential = Row & { name: string; userId: string; channelId: string; credential: EncryptedCredential; implicit?: boolean }
type AccountFields = { name: string; enabled: boolean; profileId?: string; roleUid?: string; server?: string;
  attendanceGameId?: string; dailyAt?: string; lastScheduledDay?: string }
type Account = Row & AccountFields & { userId: string; credentialId: string }
type LegacyAccount = Row & AccountFields & { userId?: string; credentialId?: string; credential?: EncryptedCredential }
type Result = Row & CommunitySignResult & { day: string; time: string }
type BatchRow = { id: string; name: string; game: string; platform: string; status: CommunitySignResult['status']; message: string }
export type ActivityRecord = Row & { status: keyof typeof activityLabels; time: string; snapshotTime?: string; message?: string; metrics: CommunityMetric[] }
type CredentialOrder = Row & { ids: string[] }

declare module '@auto-mas/plugin-sdk/server/database' {
  interface MasTables {
    'community-accounts': Account
    'community-users': CommunityUser
    'community-credentials': Credential
    'community-results': Result
    'community-activity': ActivityRecord
    'community-settings': CredentialOrder
  }
}

type Mirrors = {
  accounts: DatabaseMirror<typeof accountTable>
  users: DatabaseMirror<typeof userTable>
  credentials: DatabaseMirror<typeof credentialTable>
  results: DatabaseMirror<typeof resultTable>
  activity: DatabaseMirror<typeof activityTable>
  settings: DatabaseMirror<typeof settingsTable>
}
type CredentialChange = { id?: string; userId?: string; channelId?: string; name: string; credential?: string }
type AccountChange = { id?: string; name: string; userId?: string; credentialId?: string; credential?: string; enabled?: boolean;
  profileId?: string; roleUid?: string; server?: string; attendanceGameId?: string }
type QrChannelId = 'miyoushe' | 'skland'
type QrSession = {
  id: string
  channelId: QrChannelId
  credentialId?: string
  userId?: string
  name: string
  expiresAt: number
  challenge: MiyousheQrChallenge | SklandQrChallenge
  polling?: Promise<QrPollOutcome>
}
export type QrStartResult = { sessionId: string; channelId: QrChannelId; channel: string; qrImage: string; expiresAt: string }
export type QrPollOutcome =
  | { status: 'waiting' | 'scanned' | 'expired' | 'canceled'; message?: string }
  | { status: 'confirmed'; credentialId: string; credentialName: string; message: string }
const qrChannels = new Set<string>(['miyoushe', 'skland'])
const qrSessionTtlMs = 5 * 60 * 1000
const maxQrSessions = 16

function profileFor(id = cloudGenshinProvider.id) {
  const profile = profilesById.get(id)
  if (!profile) throw new Error('该游戏社区暂不支持')
  return profile
}

function providerClock(now: Date) {
  const parts = Object.fromEntries(shanghai.formatToParts(now).map(({ type, value }) => [type, value]))
  return { day: `${parts.year}-${parts.month}-${parts.day}`, time: `${parts.hour}:${parts.minute}` }
}

export class CommunitySignIn {
  readonly gachaEnabled: boolean
  private readonly gacha: ArknightsGacha
  private readonly vault: CredentialVault
  private readonly database: MasDatabase
  private readonly accounts: Mirrors['accounts']
  private readonly communityUsers: Mirrors['users']
  private readonly credentialRows: Mirrors['credentials']
  private readonly results: Mirrors['results']
  private readonly activityRows: Mirrors['activity']
  private readonly settings: Mirrors['settings']
  private readonly request: typeof fetch
  private readonly clock: () => Date
  private readonly pause?: (signal: AbortSignal) => Promise<void>
  private readonly abort = new AbortController()
  private readonly updating = new Set<string>()
  private readonly credentialUpdates = new Set<string>()
  private readonly running = new Map<string, Promise<Result>>()
  private readonly credentialSigning = new Set<string>()
  private readonly reading = new Map<string, Promise<ActivityRecord>>()
  private readonly qrSessions = new Map<string, QrSession>()
  readonly sms: CommunitySmsLogin
  readonly calendar: CommunityCalendar
  readonly archive: GachaArchive
  readonly wiki: EndfieldWiki
  private readonly missions = new MiyousheMissions()
  private readonly missionRuns = new Map<string, Promise<MissionResult>>()
  private archiveFetch?: Promise<unknown>
  private readonly passwordLogins = new Map<string, Promise<unknown>>()
  private sweeping?: Promise<boolean>
  private manualBatch?: Promise<BatchRow[]>
  private reportBatch: (notice: SourceNotice) => void = () => {}

  /** Upgrades legacy accounts and loads the community configuration into memory. Call `close` when done. */
  static async open(dataDir: string, database: MasDatabase, request: typeof fetch, clock = () => new Date(),
    pause?: (signal: AbortSignal) => Promise<void>, gachaEnabled = false) {
    const isLegacy = (account: LegacyAccount) => !account.userId || !account.credentialId || !!account.credential
    if ((await database.list(accountTable) as LegacyAccount[]).some(isLegacy)) await database.transaction(async tx => {
      for (const { credential, ...account } of (await tx.list(accountTable) as LegacyAccount[]).filter(isLegacy)) {
        const userId = account.userId || account.id
        const credentialId = account.credentialId || account.id
        if (!await tx.get(userTable, userId)) await tx.put(userTable, { id: userId, name: account.name })
        if (credential && !await tx.get(credentialTable, credentialId)) {
          const profileId = account.profileId ?? cloudGenshinProvider.id
          const channelId = channelsByProfile.get(profileId)?.id ?? profileId
          // The previous vault encrypted this ciphertext with the game entry ID as its associated data.
          await tx.put(credentialTable, { id: account.id, name: account.name, userId, channelId, credential })
          await tx.put(accountTable, { ...account, userId, credentialId: account.id })
        } else {
          await tx.put(accountTable, { ...account, userId, credentialId })
        }
      }
    })
    const mirrors: Partial<Mirrors> = {}
    try {
      mirrors.accounts = await database.mirror(accountTable)
      mirrors.users = await database.mirror(userTable)
      mirrors.credentials = await database.mirror(credentialTable)
      mirrors.results = await database.mirror(resultTable)
      mirrors.activity = await database.mirror(activityTable)
      mirrors.settings = await database.mirror(settingsTable)
    } catch (error) {
      for (const mirror of Object.values(mirrors)) mirror.dispose()
      throw error
    }
    return new CommunitySignIn(dataDir, database, mirrors as Mirrors, request, clock, pause, gachaEnabled)
  }

  /** Prefer `CommunitySignIn.open`, which upgrades legacy accounts and creates `mirrors`. */
  private logger?: SystemLogger

  constructor(dataDir: string, database: MasDatabase, mirrors: Mirrors, request: typeof fetch, clock = () => new Date(),
    pause?: (signal: AbortSignal) => Promise<void>, gachaEnabled = false) {
    this.gachaEnabled = gachaEnabled
    this.gacha = new ArknightsGacha(database)
    this.vault = new CredentialVault(dataDir)
    this.database = database
    this.accounts = mirrors.accounts
    this.communityUsers = mirrors.users
    this.credentialRows = mirrors.credentials
    this.results = mirrors.results
    this.activityRows = mirrors.activity
    this.settings = mirrors.settings
    this.request = request
    this.clock = clock
    this.pause = pause
    this.calendar = new CommunityCalendar(database, () => this.providerContext())
    this.archive = new GachaArchive(database)
    this.wiki = new EndfieldWiki(database, () => this.providerContext())
    this.sms = new CommunitySmsLogin(() => this.providerContext(), (channelId, target, credential, signal) => {
      if (target.id && this.credentialRecord(target.id).channelId !== channelId) throw new Error('该凭据已更换社区渠道')
      return this.saveCredential({ ...target, channelId, credential }, signal)
    })
  }

  private account(id: string): Account {
    const entry = this.accounts.get(id)
    if (!entry) throw new Error('社区账号不存在')
    return entry
  }

  private mutable(id: string) {
    if (this.abort.signal.aborted) throw new Error('游戏社区已停用')
    const credentialId = this.accounts.get(id)?.credentialId
    if (this.roleBusy(id) || (credentialId && (this.credentialUpdates.has(credentialId) || this.credentialSigning.has(credentialId)))) {
      throw new Error('该游戏角色或关联凭据正在处理，请稍后重试')
    }
  }

  private roleBusy(id: string) {
    return this.running.has(id) || this.updating.has(id) || this.reading.has(id) || this.gacha.busy(id)
  }

  private credentialRecord(id: string) {
    const credential = this.credentialRows.get(id)
    if (!credential) throw new Error('社区凭据不存在')
    return credential
  }

  private rolesForCredential(id: string) {
    return this.accounts.list().filter(account => account.credentialId === id)
  }

  private ensureCredentialAvailable(id: string) {
    if (this.credentialUpdates.has(id) || this.credentialSigning.has(id)) throw new Error('该社区凭据正在处理，请稍后重试')
  }

  private mutableCredential(id: string) {
    this.abort.signal.throwIfAborted()
    this.ensureCredentialAvailable(id)
    const attached = this.rolesForCredential(id)
    if (attached.some(account => this.roleBusy(account.id))) throw new Error('关联游戏角色正在处理，请稍后重试')
    return attached
  }

  private exposeCredential(credential: Credential, roleCount: number) {
    return {
      id: credential.id, userId: credential.userId, userName: this.communityUsers.get(credential.userId)?.name,
      name: credential.name, channelId: credential.channelId, channel: channelsById.get(credential.channelId)?.title ?? '暂不可用', roleCount,
    }
  }

  private expose(account: Account) {
    const latest = this.results.get(account.id)
    const activity = this.activityRows.get(account.id)
    const profile = profilesById.get(account.profileId ?? cloudGenshinProvider.id)
    const serverLabel = account.server
      ? (profile?.serverOptions?.find(option => option.value === account.server)?.label ?? account.server)
      : undefined
    return {
      id: account.id, name: account.name, userId: account.userId, userName: this.communityUsers.get(account.userId)?.name,
      credentialId: account.credentialId, credentialName: this.credentialRows.get(account.credentialId)?.name,
      profileId: account.profileId ?? cloudGenshinProvider.id, game: profile?.title ?? '未知游戏',
      provider: profile?.platform ?? '暂不可用', roleUid: account.roleUid, server: account.server, serverLabel, enabled: Boolean(account.enabled),
      dailyAt: account.dailyAt, status: latest && signLabels[latest.status], time: latest?.time, message: latest?.message,
      canSign: !!profile && profile.supportsSign !== false,
      canReadActivity: !!profile?.activity, activityStatus: activity ? activityLabels[activity.status] : undefined,
      activityTime: activity?.snapshotTime, activitySummary: activity?.metrics.map(metric => `${metric.label} ${metric.value}`).join(' · '),
    }
  }

  profiles() { return availableProfiles }

  channels() { return availableChannels }

  supportsQrLogin(channelId?: string): channelId is QrChannelId {
    return typeof channelId === 'string' && qrChannels.has(channelId)
  }

  supportsSmsLogin(channelId?: string) { return !!channelId && smsProviders.has(channelId) }
  supportsPasswordLogin(channelId?: string) { return channelId === 'taygedo' }

  startSmsLogin(input: Omit<SmsTarget, 'name'> & { name?: string; phone: string; channelId?: string }) {
    const existing = input.id !== undefined ? this.credentialRecord(input.id) : undefined
    const provider = smsProviders.get(existing?.channelId ?? input.channelId ?? 'kuro')
    if (!provider || (existing && input.channelId && existing.channelId !== input.channelId)) throw new Error('该凭据的社区渠道不支持此次短信登录')
    const userId = existing?.userId ?? input.userId
    if (userId !== undefined && !this.communityUsers.has(userId)) throw new Error('社区用户不存在')
    const name = (input.name ?? existing?.name ?? `新${provider.title}凭据`).trim()
    if (!name || name.length > 100) throw new Error('请输入不超过 100 个字符的凭据备注')
    if (existing) this.mutableCredential(existing.id)
    return this.sms.start(provider, { id: existing?.id, userId, name }, input.phone)
  }

  async loginByPassword(input: { id?: string; userId?: string; name?: string; username: string; password: string }) {
    this.abort.signal.throwIfAborted()
    const existing = input.id ? this.credentialRecord(input.id) : undefined
    if (existing?.channelId && !this.supportsPasswordLogin(existing.channelId)) throw new Error('请选择塔吉多凭据')
    const name = (input.name ?? existing?.name ?? '新塔吉多凭据').trim()
    if (!name || name.length > 100) throw new Error('请输入不超过 100 个字符的凭据备注')
    const userId = existing?.userId ?? input.userId
    if (userId && !this.communityUsers.has(userId)) throw new Error('社区用户不存在')
    if (existing) this.mutableCredential(existing.id)
    const loginId = createHash('sha256').update(input.username).digest('hex')
    if (this.passwordLogins.has(loginId) || this.passwordLogins.size >= 4) throw new Error('已有登录请求正在处理，请稍后重试')
    const run = async () => {
      const previous = existing ? await this.reveal(existing).catch(() => undefined) : undefined
      const credential = await loginTaygedoPassword(input.username, input.password, this.providerContext(), previous)
      if (existing && this.credentialRecord(existing.id).credential.nonce !== existing.credential.nonce) throw new Error('社区凭据已被更新，请重新开始登录')
      const saved = await this.saveCredential({ id: existing?.id, userId, channelId: 'taygedo', name, credential })
      return { credentialId: saved.id, credentialName: saved.name }
    }
    const operation = run()
    this.passwordLogins.set(loginId, operation)
    try { return await operation } finally { this.passwordLogins.delete(loginId) }
  }

  supportsRoleSync(channelId: string) { return Boolean(channelsById.get(channelId)?.discover) }

  async runMiyousheMissions(id: string, verify?: { sessionId: string; proof: unknown }) {
    const record = this.credentialRecord(id)
    if (record.channelId !== 'miyoushe') throw new ProviderError('请选择米游社凭据')
    this.mutableCredential(id)
    this.credentialSigning.add(id)
    const operation = this.reveal(record).then(secret => this.missions.execute(id, record.credential.nonce, secret, this.providerContext(), verify))
    this.missionRuns.set(id, operation)
    try { return await operation } finally {
      this.credentialSigning.delete(id)
      this.missionRuns.delete(id)
    }
  }

  cancelMiyousheMissions(id: string, sessionId: string) { this.missions.cancel(id, sessionId) }

  onBatch(callback: (notice: SourceNotice) => void) { this.reportBatch = callback }

  logTo(logger: SystemLogger) { this.logger = logger }

  gachaRoles() {
    this.assertGacha()
    return this.accounts.list().filter(account => account.profileId === 'skland-arknights' && !!account.roleUid)
      .map(account => ({ id: account.id, label: `${account.name} · ${account.roleUid}`, enabled: account.enabled }))
  }

  private assertGacha() {
    if (!this.gachaEnabled) throw new Error('明日方舟寻访记录尚未启用')
  }

  private gachaRole(id: string) {
    this.assertGacha()
    const account = this.account(id)
    const roleUid = account.roleUid
    if (account.profileId !== 'skland-arknights' || !roleUid) throw new Error('请选择已绑定的明日方舟角色')
    return { id, roleUid, server: account.server, enabled: account.enabled, account }
  }

  queryGacha(id: string, pool: string, page: number) {
    return this.gacha.query(this.gachaRole(id), pool, page)
  }

  syncGacha(id: string) {
    const role = this.gachaRole(id)
    if (!role.enabled) throw new Error('该游戏角色已停用')
    if (!this.gacha.busy(id)) this.mutable(id)
    return this.gacha.sync(role, () => this.reveal(this.targetRecord(role.account)), this.providerContext())
  }

  async syncGachaLink(game: string, source: string, uid: string, timezone: number, pages: number) {
    if (!Number.isInteger(timezone) || timezone < -12 || timezone > 14 || !Number.isInteger(pages) || pages < 1 || pages > 50) {
      throw new Error('请填写有效时区和 1 至 50 的分页上限')
    }
    if (this.archiveFetch) throw new Error('正在读取另一份抽卡记录，请稍后重试')
    const task = fetchGachaLink(game, source, uid, timezone, pages, this.providerContext())
    this.archiveFetch = task
    try {
      const result = await task
      this.abort.signal.throwIfAborted()
      if (!result.rows.length && result.warnings.length) throw new Error('未读取到有效记录，请核对链接是否完整有效')
      return { ...await this.archive.merge(result.rows), warnings: result.warnings }
    } finally { this.archiveFetch = undefined }
  }

  private pruneQrSessions(nowMs = this.clock().getTime()) {
    for (const [id, session] of this.qrSessions) {
      if (session.expiresAt <= nowMs) this.qrSessions.delete(id)
    }
    while (this.qrSessions.size >= maxQrSessions) {
      const oldest = this.qrSessions.keys().next().value
      if (!oldest) break
      this.qrSessions.delete(oldest)
    }
  }

  async startQrLogin(input: { id?: string; userId?: string; channelId?: string; name?: string }): Promise<QrStartResult> {
    this.abort.signal.throwIfAborted()
    const existing = input.id !== undefined ? this.credentialRecord(input.id) : undefined
    const channelId = existing?.channelId ?? input.channelId
    if (!this.supportsQrLogin(channelId)) throw new Error('该社区渠道暂不支持扫码登录')
    const channel = channelsById.get(channelId)!
    const userId = existing?.userId ?? input.userId
    if (userId !== undefined && !this.communityUsers.has(userId)) throw new Error('社区用户不存在')
    const name = (input.name ?? existing?.name ?? channel.title).trim()
    if (!name || name.length > 100) throw new Error('请输入不超过 100 个字符的凭据备注')
    if (existing) this.mutableCredential(existing.id)

    const context = this.providerContext()
    const challenge = channelId === 'miyoushe'
      ? await createMiyousheQrLogin(context)
      : await createSklandQrLogin(context)
    this.abort.signal.throwIfAborted()
    const qrImage = renderQrSvgDataUrl(challenge.qrUrl)
    const nowMs = this.clock().getTime()
    this.pruneQrSessions(nowMs)
    const sessionId = randomUUID()
    const expiresAt = nowMs + qrSessionTtlMs
    this.qrSessions.set(sessionId, {
      id: sessionId, channelId, credentialId: existing?.id, userId, name, expiresAt, challenge,
    })
    return { sessionId, channelId, channel: channel.title, qrImage, expiresAt: new Date(expiresAt).toISOString() }
  }

  async pollQrLogin(sessionId: string): Promise<QrPollOutcome> {
    this.abort.signal.throwIfAborted()
    const session = this.qrSessions.get(sessionId)
    if (!session) return { status: 'expired', message: '扫码会话已失效，请重新生成二维码' }
    if (session.polling) return session.polling
    if (this.clock().getTime() > session.expiresAt) {
      this.qrSessions.delete(sessionId)
      return { status: 'expired', message: '二维码已过期，请重新生成' }
    }
    const task = (async (): Promise<QrPollOutcome> => {
      const context = this.providerContext()
      const outcome = session.channelId === 'miyoushe'
        ? await pollMiyousheQrLogin(context, session.challenge as MiyousheQrChallenge)
        : await pollSklandQrLogin(context, session.challenge as SklandQrChallenge)
      this.abort.signal.throwIfAborted()
      if (!this.qrSessions.has(sessionId)) return { status: 'canceled', message: '扫码会话已取消' }
      if (outcome.status !== 'confirmed') {
        if (outcome.status === 'expired' || outcome.status === 'canceled') this.qrSessions.delete(sessionId)
        return { status: outcome.status, ...(outcome.message ? { message: outcome.message } : {}) }
      }
      this.qrSessions.delete(sessionId)
      const saved = await this.saveCredential({
        id: session.credentialId,
        userId: session.userId,
        channelId: session.channelId,
        name: session.name,
        credential: outcome.credential,
      })
      return { status: 'confirmed', credentialId: saved.id, credentialName: saved.name, message: '扫码登录成功，凭据已加密保存' }
    })()
    session.polling = task
    try {
      return await task
    } finally {
      if (this.qrSessions.get(sessionId) === session) session.polling = undefined
    }
  }

  cancelQrLogin(sessionId: string) {
    this.qrSessions.delete(sessionId)
  }

  async syncCredentialRoles(credentialId: string) {
    this.abort.signal.throwIfAborted()
    const record = this.credentialRecord(credentialId)
    const channel = channelsById.get(record.channelId)
    if (!channel?.discover) throw new Error('该社区渠道暂不支持自动同步绑定角色')
    this.mutableCredential(record.id)
    this.credentialUpdates.add(record.id)
    let discovered: DiscoveredCommunityRole[]
    try {
      const context = this.providerContext()
      const discover = channel.discover
      const { value, current, secret } = await this.withCredential(record, channel.refreshCredential, input => discover(input, context))
      if (value.updatedCredential && value.updatedCredential !== secret) await this.replaceCredential(current, value.updatedCredential)
      discovered = value.roles
      this.abort.signal.throwIfAborted()
    } finally { this.credentialUpdates.delete(record.id) }
    let added = 0
    let skipped = 0
    let updated = 0
    const arknightsBindings = new Map<string, number>()
    for (const role of discovered) if (role.profileId === 'skland-arknights') {
      arknightsBindings.set(role.roleUid, (arknightsBindings.get(role.roleUid) ?? 0) + 1)
    }
    for (const role of discovered) {
      const matching = this.rolesForCredential(record.id).filter(existing =>
        (existing.profileId ?? cloudGenshinProvider.id) === role.profileId
        && (existing.roleUid ?? '') === role.roleUid)
      const exact = matching.find(existing => (existing.server ?? '') === role.server)
      const repair = role.profileId === 'skland-arknights' && arknightsBindings.get(role.roleUid) === 1 && matching.length === 1
      const existing = exact ?? (repair ? matching[0] : undefined)
      if (existing) {
        if (role.profileId === 'skland-arknights' && (existing.server !== role.server || existing.attendanceGameId !== role.attendanceGameId)) {
          this.mutableCredential(record.id)
          await this.database.put(accountTable, { ...existing, server: role.server, attendanceGameId: role.attendanceGameId })
          updated++
        } else skipped++
        continue
      }
      await this.save({
        credentialId: record.id,
        profileId: role.profileId,
        roleUid: role.roleUid,
        server: role.server,
        attendanceGameId: role.attendanceGameId,
        name: role.name,
      })
      added++
    }
    const message = discovered.length === 0
      ? '未在官方接口查询到该凭据下已绑定的游戏角色'
      : added || updated
        ? [added && `已同步 ${added} 个新角色`, updated && `已更新 ${updated} 个已有角色的区服信息`, skipped && `跳过 ${skipped} 个已有角色`].filter(Boolean).join('，')
        : `已存在全部 ${skipped} 个绑定角色，无需重复添加`
    return { discovered: discovered.length, added, skipped, updated, message }
  }

  credentials(userId?: string) {
    const counts = new Map<string, number>()
    for (const { credentialId } of this.accounts.list()) counts.set(credentialId, (counts.get(credentialId) ?? 0) + 1)
    return this.orderedCredentials()
      .filter(credential => userId === undefined || credential.userId === userId)
      .map(credential => this.exposeCredential(credential, counts.get(credential.id) ?? 0))
  }

  private orderedCredentials() {
    const order = this.settings.get(credentialOrderKey)?.ids ?? []
    const positions = new Map(order.map((id, index) => [id, index]))
    return this.credentialRows.list()
      .sort((a, b) => (positions.get(a.id) ?? order.length) - (positions.get(b.id) ?? order.length))
  }

  async moveCredential(id: string, target: string, after: boolean) {
    this.credentialRecord(id)
    this.credentialRecord(target)
    if (id === target) return
    const ids = this.orderedCredentials().map(row => row.id).filter(value => value !== id)
    ids.splice(ids.indexOf(target) + (after ? 1 : 0), 0, id)
    await this.database.put(settingsTable, { id: credentialOrderKey, ids })
  }

  credential(id: string) {
    const credential = this.credentialRows.get(id)
    return credential && this.exposeCredential(credential, this.rolesForCredential(id).length)
  }

  async saveCredential(input: CredentialChange, signal?: AbortSignal) {
    const name = input.name.trim()
    if (!name || name.length > 100) throw new Error('请输入不超过 100 个字符的凭据备注')
    const existing = input.id !== undefined ? this.credentialRecord(input.id) : undefined
    const id = existing?.id ?? randomUUID()
    const owner = input.userId ?? existing?.userId
    const userId = owner ?? id
    const channel = channelsById.get(input.channelId ?? existing?.channelId ?? '')
    if (!channel) throw new Error('请选择支持的社区渠道')
    if (owner !== undefined && !this.communityUsers.has(owner)) throw new Error('社区用户不存在')
    const attached = this.mutableCredential(id)
    const channelChanged = existing !== undefined && channel.id !== existing.channelId
    if (existing && attached.length && (channelChanged || userId !== existing.userId)) {
      throw new Error('请先移除或重新关联该凭据下的游戏角色')
    }
    this.credentialUpdates.add(id)
    try {
      const replacement = input.credential ? channel.profiles[0].validateCredential(input.credential) : undefined
      if (channelChanged && !replacement) throw new Error('更换社区渠道时请填写相应的凭据')
      const credential = replacement ? await this.vault.seal(id, replacement) : existing?.credential
      if (!credential) throw new Error('请输入已授权的社区凭据')
      this.abort.signal.throwIfAborted()
      signal?.throwIfAborted()
      const saved = await this.database.transaction(async tx => {
        if (owner === undefined) await tx.put(userTable, { id: userId, name })
        else if (!await tx.get(userTable, owner)) throw new Error('社区用户不存在')
        return tx.put(credentialTable, { id, userId, channelId: channel.id, name, credential })
      })
      return this.exposeCredential(saved, attached.length)
    } finally {
      this.credentialUpdates.delete(id)
    }
  }

  async removeCredential(id: string) {
    this.credentialRecord(id)
    if (this.mutableCredential(id).length) throw new Error('请先移除或重新关联该凭据下的游戏角色')
    await this.database.remove(credentialTable, id)
    this.missions.cancel(id)
  }

  users() {
    const users = this.communityUsers.list()
    const summaries = new Map(users.map(({ id, name }) => [id, { id, name, credentialCount: 0, providers: new Set<string>() }]))
    for (const credential of this.credentialRows.list()) {
      const summary = summaries.get(credential.userId)
      if (!summary) continue
      summary.credentialCount++
      const channel = channelsById.get(credential.channelId)
      if (channel) summary.providers.add(channel.title)
    }
    return [...summaries.values()].map(summary => ({ ...summary, providers: [...summary.providers] }))
  }

  user(id: string) {
    return this.users().find(user => user.id === id)
  }

  async saveUser(input: { id?: string; name: string }) {
    this.abort.signal.throwIfAborted()
    const name = input.name.trim()
    if (!name || name.length > 100) throw new Error('请输入不超过 100 个字符的用户称呼')
    if (input.id !== undefined && !this.communityUsers.has(input.id)) throw new Error('社区用户不存在')
    const id = input.id ?? randomUUID()
    await this.database.put(userTable, { id, name })
    return this.user(id)!
  }

  async removeUser(id: string) {
    this.abort.signal.throwIfAborted()
    const user = this.user(id)
    if (!user) throw new Error('社区用户不存在')
    if (user.credentialCount) throw new Error('请先移动或删除该用户的社区凭据')
    await this.database.remove(userTable, id)
  }

  list() {
    return this.accounts.list().map(account => this.expose(account))
  }

  private async removeUnusedImplicitCredential(id: string, tx: DatabaseTransaction) {
    const credential = await tx.get(credentialTable, id)
    if (credential?.implicit && !(await tx.list(accountTable, { where: { credentialId: id }, fields: ['id'] })).length) {
      await tx.remove(credentialTable, id)
    }
  }

  async save(input: AccountChange) {
    const name = input.name.trim()
    if (!name || name.length > 100) throw new Error('请输入不超过 100 个字符的称呼')
    const existing = input.id !== undefined ? this.account(input.id) : undefined
    const id = existing?.id ?? randomUUID()
    const selected = input.credentialId !== undefined ? this.credentialRecord(input.credentialId) : undefined
    const owner = input.userId ?? selected?.userId ?? existing?.userId
    if (owner !== undefined && !this.communityUsers.has(owner)) throw new Error('社区用户不存在')
    const userId = owner ?? id
    this.mutable(id)
    if (selected) this.ensureCredentialAvailable(selected.id)
    this.updating.add(id)
    let lockingCredential: string | undefined
    try {
      const previousProfile = existing?.profileId ?? cloudGenshinProvider.id
      const selectedChannel = selected && channelsById.get(selected.channelId)
      const selectedProfile = selectedChannel?.profiles.length === 1 ? selectedChannel.profiles[0].id : undefined
      const profile = profileFor(input.profileId ?? (existing ? previousProfile : selectedProfile))
      const channel = channelsByProfile.get(profile.id)!
      const changingProfile = !!existing && profile.id !== previousProfile
      const isCloud = channel.id === 'cloud-genshin'
      const roleUid = isCloud ? undefined : (input.roleUid?.trim() ?? (changingProfile ? undefined : existing?.roleUid)) || undefined
      const server = isCloud ? undefined : (input.server?.trim() ?? (changingProfile ? undefined : existing?.server)) || undefined
      if ((profile.roleRequired || roleUid) && !/^\d{1,32}$/u.test(roleUid ?? '')) throw new Error('请输入有效的游戏角色 UID')
      if ((profile.serverRequired || server) && !/^[\w-]{1,40}$/u.test(server ?? '')) throw new Error('请输入有效的服务器标识')
      profile.validateRole?.({ roleUid, server })
      if (selected && input.credential) throw new Error('已有凭据请在社区凭据页面更新')

      const previous = existing && this.credentialRows.get(existing.credentialId)
      const replacement = input.credential ? profile.validateCredential(input.credential) : undefined
      let credential = selected ?? previous
      let credentialChange: Credential | undefined
      if (replacement) {
        const reusable = previous?.implicit && this.rolesForCredential(previous.id).every(role => role.id === id) ? previous : undefined
        const credentialId = reusable?.id ?? (existing ? randomUUID() : id)
        if (reusable) {
          lockingCredential = reusable.id
          this.credentialUpdates.add(lockingCredential)
        }
        const sealed = await this.vault.seal(credentialId, replacement)
        credential = credentialChange = { id: credentialId, userId, name: reusable?.name ?? name, channelId: channel.id, credential: sealed, implicit: true }
      }
      if (!credential) throw new Error('请选择或填写已授权的社区凭据')
      if (credential.channelId !== channel.id) throw new Error('所选凭据不支持该游戏的社区渠道')
      if (credential.userId !== userId) {
        if (selected || this.rolesForCredential(credential.id).some(role => role.id !== id)) {
          throw new Error('请选择目标用户自己的同渠道社区凭据')
        }
        credentialChange = { ...credential, userId }
      }
      const credentialId = credential.id
      const changedTarget = changingProfile || roleUid !== existing?.roleUid || server !== existing?.server
      this.abort.signal.throwIfAborted()
      const account = await this.database.transaction(async tx => {
        if (owner !== undefined) {
          if (!await tx.get(userTable, userId)) throw new Error('社区用户不存在')
        } else {
          await tx.put(userTable, { id: userId, name })
        }
        const duplicate = (await tx.list(accountTable, { where: { credentialId } })).some(role => role.id !== id
          && (role.profileId ?? cloudGenshinProvider.id) === profile.id && (isCloud || role.roleUid === roleUid && role.server === server))
        if (duplicate) throw new Error('该凭据已添加同一个游戏角色')
        if (credentialChange) await tx.put(credentialTable, credentialChange)
        if (changedTarget) {
          await tx.remove(resultTable, id)
          await tx.remove(activityTable, id)
        }
        return tx.put(accountTable, { ...existing, id, userId, credentialId, name, profileId: profile.id, roleUid,
          server, attendanceGameId: input.attendanceGameId ?? (changedTarget ? undefined : existing?.attendanceGameId),
          enabled: input.enabled ?? existing?.enabled ?? true,
          lastScheduledDay: changedTarget ? undefined : existing?.lastScheduledDay })
      })
      return this.expose(account)
    } finally {
      if (lockingCredential) this.credentialUpdates.delete(lockingCredential)
      this.updating.delete(id)
    }
  }

  async toggle(id: string, enabled?: boolean) {
    this.mutable(id)
    const account = this.account(id)
    return this.expose(await this.database.put(accountTable, { ...account, enabled: enabled ?? !account.enabled }))
  }

  async schedule(id: string, time?: string) {
    if (time !== undefined && !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time)) throw new Error('请输入 24 小时制时间，例如 09:15')
    this.mutable(id)
    const account = this.account(id)
    if (time && profileFor(account.profileId).supportsSign === false) throw new Error('该游戏社区项目仅支持查询')
    return this.expose(await this.database.put(accountTable, { ...account, dailyAt: time }))
  }

  async remove(id: string) {
    this.mutable(id)
    const account = this.account(id)
    await this.database.transaction(async tx => {
      await tx.remove(accountTable, id)
      await tx.remove(resultTable, id)
      await tx.remove(activityTable, id)
      await this.gacha.remove(id, tx)
      await this.removeUnusedImplicitCredential(account.credentialId, tx)
    })
  }

  private targetRecord(account: Account) {
    const record = this.credentialRows.get(account.credentialId)
    const profileId = account.profileId ?? cloudGenshinProvider.id
    if (!record || record.userId !== account.userId || channelsByProfile.get(profileId)?.id !== record.channelId) {
      throw new ProviderError('该游戏角色尚未关联有效的社区凭据', 'unavailable')
    }
    return record
  }

  private async reveal(record: Credential) {
    const credential = await this.vault.reveal(record.id, record.credential).catch(() => undefined)
    this.abort.signal.throwIfAborted()
    if (!credential) throw new ProviderError('无法读取社区凭据，请重新配置', 'unavailable')
    return credential
  }

  private async target(account: Account) {
    return { credential: await this.reveal(this.targetRecord(account)), roleUid: account.roleUid, server: account.server }
  }

  private async replaceCredential(record: Credential, next: string) {
    const sealed = await this.vault.seal(record.id, next)
    this.abort.signal.throwIfAborted()
    const current = this.credentialRecord(record.id)
    if (current.credential.nonce !== record.credential.nonce || current.channelId !== record.channelId) {
      throw new ProviderError('社区凭据已经变更，请重新操作')
    }
    return this.database.put(credentialTable, { ...current, credential: sealed })
  }

  private async withCredential<T>(record: Credential, refresh: CommunityProvider['refreshCredential'], operation: (secret: string) => Promise<T>) {
    const secret = await this.reveal(record)
    try { return { value: await operation(secret), current: record, secret } }
    catch (error) {
      if (!refresh || !(error instanceof ProviderError) || error.status !== 'unavailable') throw error
      const replacement = await refresh(secret, this.providerContext())
      const current = await this.replaceCredential(record, replacement)
      return { value: await operation(replacement), current, secret: replacement }
    }
  }

  private providerContext() {
    return { request: this.request, signal: this.abort.signal, now: this.clock(), pause: this.pause }
  }

  private async sign(account: Account, day: string): Promise<Result> {
    let outcome: CommunitySignResult
    try {
      const profile = profileFor(account.profileId)
      const context = this.providerContext()
      const response = await this.withCredential(this.targetRecord(account), profile.refreshCredential,
        credential => profile.sign({ credential, roleUid: account.roleUid, server: account.server, attendanceGameId: account.attendanceGameId }, context))
      outcome = response.value
    } catch (error) {
      const known = error instanceof ProviderError
      outcome = { status: known && error.status === 'verification' ? 'verification' : 'failed',
        message: known ? error.message : '社区签到失败，请检查账号配置和网络' }
      if (!this.abort.signal.aborted) this.logger?.warn('账号「%s」签到%s：%s', account.name, outcome.status === 'verification' ? '需要验证' : '失败', errorText(error))
    }
    this.abort.signal.throwIfAborted()
    if (['success', 'already'].includes(outcome.status)) this.logger?.info('账号「%s」%s', account.name, signLabels[outcome.status])
    return this.database.put(resultTable, { id: account.id, day, time: this.clock().toISOString(), ...outcome })
  }

  activity(id: string) {
    this.account(id)
    return this.activityRows.get(id)
  }

  async refreshActivity(id: string) {
    const pending = this.reading.get(id)
    if (pending) return pending
    this.mutable(id)
    const account = this.account(id)
    if (!account.enabled) throw new Error('该社区账号已停用')
    const profile = profileFor(account.profileId)
    if (!profile.activity) throw new Error('该游戏的社区接口暂不提供游戏内信息')
    const action = this.readActivity(account, profile.activity)
    this.reading.set(id, action)
    try { return await action } finally { this.reading.delete(id) }
  }

  private async readActivity(account: Account, read: NonNullable<CommunityProvider['activity']>): Promise<ActivityRecord> {
    const previous = this.activity(account.id)
    let result: Pick<ActivityRecord, 'status' | 'snapshotTime' | 'metrics' | 'message'>
    try {
      const metrics = await read(await this.target(account), this.providerContext())
      if (!metrics.length) throw new ProviderError('上游没有返回该角色的游戏内信息', 'unavailable')
      result = { status: 'success', snapshotTime: this.clock().toISOString(), metrics }
    } catch (error) {
      result = { status: error instanceof ProviderError ? error.status : 'failed', snapshotTime: previous?.snapshotTime,
        metrics: previous?.metrics ?? [], message: error instanceof ProviderError ? error.message : '刷新游戏内信息失败，请检查账号配置和网络' }
      if (!this.abort.signal.aborted) this.logger?.warn('账号「%s」的游戏内信息刷新失败：%s', account.name, errorText(error))
    }
    this.abort.signal.throwIfAborted()
    return this.database.put(activityTable, { ...result, id: account.id, time: this.clock().toISOString() })
  }

  async run(id: string): Promise<Result> {
    const pending = this.running.get(id)
    if (pending) return pending
    this.mutable(id)
    const account = this.account(id)
    if (!account.enabled) throw new Error('该社区账号已停用')
    if (profileFor(account.profileId).supportsSign === false) throw new Error('该游戏社区项目仅支持查询')
    const { day } = providerClock(this.clock())
    const latest = this.results.get(id)
    if (latest?.day === day && ['success', 'already'].includes(latest.status)) {
      return { ...latest, status: 'already', message: '该账号当天已完成签到' }
    }
    const action = this.sign(account, day)
    this.credentialSigning.add(account.credentialId)
    this.running.set(id, action)
    try {
      return await action
    } finally {
      this.running.delete(id)
      this.credentialSigning.delete(account.credentialId)
    }
  }

  private async batchRow(account: Account): Promise<BatchRow> {
    const profile = profileFor(account.profileId)
    const base = { id: account.id, name: account.name, game: profile.title, platform: profile.platform }
    try {
      const result = await this.run(account.id)
      return { ...base, status: result.status, message: result.message }
    } catch (error) {
      this.abort.signal.throwIfAborted()
      return { ...base, status: 'failed', message: error instanceof Error ? error.message : '签到未能执行' }
    }
  }

  private finishBatch(rows: BatchRow[], source: 'manual' | 'scheduled' | 'startup') {
    if (!rows.length || this.abort.signal.aborted) return
    const title = source === 'manual' ? '游戏社区手动签到汇总' : source === 'startup' ? '游戏社区启动签到汇总' : '游戏社区每日签到汇总'
    const successful = rows.filter(row => row.status === 'success').length
    const already = rows.filter(row => row.status === 'already').length
    const verification = rows.filter(row => row.status === 'verification').length
    const failed = rows.length - successful - already - verification
    const text = batchText(`成功 ${successful} · 已签到 ${already} · 失败 ${failed} · 需验证 ${verification}`,
      rows.map(row => `${row.platform} / ${row.game} · ${row.name}：${signLabels[row.status]} · ${row.message}`))
    this.logger?.info('%s：成功 %d，已签到 %d，失败 %d，需验证 %d', title, successful, already, failed, verification)
    const level: NoticeLevel = failed > 0 ? 'error' : verification > 0 ? 'warning' : 'success'
    const batch = randomUUID()
    this.reportBatch({ key: 'sign.finished', id: `community:sign.finished:${batch}`, instance: batch, level, title,
      body: text, fields: { 成功: successful, 已签到: already, 失败: failed, 需验证: verification }, time: this.clock().toISOString() })
  }

  async runAll(source: 'manual' | 'startup' = 'manual') {
    this.abort.signal.throwIfAborted()
    if (this.manualBatch) return this.manualBatch
    const action = (async () => {
      if (this.sweeping) await this.sweeping
      const rows: BatchRow[] = []
      for (const { id } of this.accounts.list()) {
        this.abort.signal.throwIfAborted()
        const account = this.accounts.get(id)
        const profile = profilesById.get(account?.profileId ?? cloudGenshinProvider.id)
        if (!account?.enabled || !profile || profile.supportsSign === false) continue
        rows.push(await this.batchRow(account))
      }
      return rows
    })()
    this.manualBatch = action
    try {
      const rows = await action
      this.finishBatch(rows, source)
      return rows
    } finally { if (this.manualBatch === action) this.manualBatch = undefined }
  }

  private async scheduleDue(): Promise<boolean> {
    const rows: BatchRow[] = []
    for (const { id } of this.accounts.list()) {
      if (this.abort.signal.aborted) break
      const account = this.accounts.get(id)
      const profile = profilesById.get(account?.profileId ?? cloudGenshinProvider.id)
      const { day, time } = providerClock(this.clock())
      if (!account?.enabled || !account.dailyAt || time < account.dailyAt || account.lastScheduledDay === day
        || this.roleBusy(id) || this.credentialUpdates.has(account.credentialId) || this.credentialSigning.has(account.credentialId)
        || !profile || profile.supportsSign === false) continue
      await this.database.put(accountTable, { ...account, lastScheduledDay: day })
      rows.push(await this.batchRow(account))
    }
    this.finishBatch(rows, 'scheduled')
    return rows.length > 0
  }

  async tickSchedule() {
    if (this.abort.signal.aborted || this.manualBatch) return false
    if (this.sweeping) return this.sweeping
    const sweep = this.scheduleDue()
    this.sweeping = sweep
    try {
      return await sweep
    } finally {
      this.sweeping = undefined
    }
  }

  async close() {
    this.abort.abort(new Error('游戏社区已停用'))
    const qrPolls = [...this.qrSessions.values()].map(session => session.polling).filter(Boolean)
    this.qrSessions.clear()
    await Promise.allSettled([...this.running.values(), ...this.reading.values(), this.sweeping, this.manualBatch,
      this.gacha.settle(), this.calendar.settle(), this.wiki.settle(), this.sms.close(), this.archiveFetch,
      ...this.passwordLogins.values(), ...this.missionRuns.values(), ...qrPolls])
    for (const mirror of [this.accounts, this.communityUsers, this.credentialRows, this.results, this.activityRows, this.settings]) mirror.dispose()
  }
}

/** Joins the summary line and the per-row lines within the host's body limit, noting how many rows were left out. */
function batchText(summary: string, lines: string[], limit = 2000) {
  let text = summary
  for (const [index, line] of lines.entries()) {
    const rest = lines.length - index - 1
    const next = `${text}\n${line}`
    const tail = rest ? `\n其余 ${rest} 项略`.length : 0
    if (next.length + tail > limit) return `${text}\n其余 ${lines.length - index} 项略`
    text = next
  }
  return text
}

export function createCommunityFeature(dataDir: string, publish: () => void = () => {}, consumeStartup = () => true): Feature {
  return {
    id: 'community', name: '游戏社区', description: '多游戏签到、体力与日常进度',
    component: { Config, inject: ['mas.ui', 'mas.database', 'mas.network'], async apply(ctx: Context, config: ReturnType<typeof Config>) {
      // 关闭动作在打开之前就登记，启动途中停用插件时资源照样归还。
      let opening: Promise<CommunitySignIn> | undefined
      ctx.effect(() => async () => { await opening?.then(opened => opened.close(), () => {}) })
      const community = await (opening = CommunitySignIn.open(dataDir, database(ctx), network(ctx).fetch, undefined, undefined, config.arknightsGacha))
      community.logTo(ctx.logger('community'))
      ctx.inject(['mas.notifications'], scope => {
        const service = scope.get('mas.notifications') as NotificationService
        const notices = service.catalog(scope, 'community', [{ key: 'sign.finished', title: '游戏社区签到汇总', level: 'success' }], { label: '游戏社区' })
        community.onBatch(notice => {
          void notices.emit(notice).catch(error => scope.logger('community').warn('无法提交游戏社区签到汇总：%s', errorText(error)))
        })
        scope.effect(() => () => community.onBatch(() => {}))
      })
      ctx.effect(() => {
        let stopped = false
        const startup = consumeStartup() && config.signOnStartup
        let failure = ''
        const tick = () => void community.tickSchedule().then(changed => {
          failure = ''
          if (changed && !stopped) publish()
        }).catch(error => {
          // 每 30 秒检查一次，同样的原因只记一次。
          const reason = errorText(error)
          if (!stopped && reason !== failure) ctx.logger('community').warn('无法完成社区签到调度：%s', reason)
          failure = reason
        })
        const timer = setInterval(tick, 30000)
        timer.unref()
        if (startup) void community.runAll('startup').then(rows => {
          if (rows.length && !stopped) publish()
        }).catch(error => {
          if (!stopped) ctx.logger('community').warn('无法完成游戏社区启动签到：%s', errorText(error))
        }).finally(() => { if (!stopped) tick() })
        else tick()
        return () => { stopped = true; clearInterval(timer) }
      })
      communityPages(ctx, community, publish)
    } },
  }
}
