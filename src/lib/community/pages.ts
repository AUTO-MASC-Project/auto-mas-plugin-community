import type { Context } from 'cordis'
import { columns, field, text, ui } from '@auto-mas/plugin-sdk/server/features'
import type { Component, Field, Input, OperationSpec, Page } from '@auto-mas/plugin-sdk/server/ui'
import { defaultCredentialName, defaultRoleName, defaultUserName } from './display-names.ts'
import type { CommunitySignIn } from './index.ts'
import { archiveGames } from './gacha-archive.ts'
import { signLabels, type CommunityMetric, type CommunityProvider } from './provider.ts'

const root = '/community'
const accountBase = `${root}/accounts`
const activityBase = `${root}/activity`
const userBase = `${root}/users`
const credentialsPath = `${root}/credentials`
const calendarRoute = { id: 'community.calendar', path: `${root}/calendar`, title: '活动日历' }
const calendarAccess = { routeId: calendarRoute.id }
const title = '游戏社区'
const idOf = (input: Input) => text(input, 'id', '账号 ID')
const accountHref = (id: string) => `${accountBase}/${encodeURIComponent(id)}`
const activityHref = (id: string) => `${activityBase}/${encodeURIComponent(id)}`
const userHref = (id: string) => `${userBase}/${encodeURIComponent(id)}`
const credentialHref = (id: string) => `${credentialsPath}/${encodeURIComponent(id)}`

type AccountRow = ReturnType<CommunitySignIn['list']>[number]
type UserRow = ReturnType<CommunitySignIn['users']>[number]
type ChannelRow = ReturnType<CommunitySignIn['channels']>[number]
type CredentialRow = ReturnType<CommunitySignIn['credentials']>[number]

/** 操作记录和能力列表里显示的名称。 */
const operations: Record<string, OperationSpec> = {
  'community.save': { name: '保存游戏角色' },
  'community.run': { name: '社区角色签到' },
  'community.run-all': { name: '一键签到' },
  'community.toggle': { name: '启停游戏角色' },
  'community.schedule': { name: '设置每日签到时间' },
  'community.remove': { name: '删除游戏角色', effect: 'destructive' },
  'community.activity.refresh': { name: '刷新游戏便笺' },
  'community.qr.start': { name: '生成社区扫码二维码' },
  'community.qr.poll': { name: '查询社区扫码结果' },
  'community.qr.cancel': { name: '取消社区扫码登录' },
  'community.sms.start': { name: '开始社区短信登录' },
  'community.sms.send': { name: '发送社区短信验证码' },
  'community.sms.login': { name: '社区短信登录' },
  'community.sms.cancel': { name: '取消社区短信登录' },
  'community.password.login': { name: '社区账号密码登录' },
  'community.missions.run': { name: '执行米游币任务' },
  'community.missions.verify': { name: '提交米游币任务验证' },
  'community.missions.cancel': { name: '取消米游币任务' },
  'community.credential.move': { name: '调整社区凭据顺序' },
  'community.credential.save': { name: '保存社区凭据' },
  'community.credential.sync-roles': { name: '同步社区角色' },
  'community.credential.remove': { name: '删除社区凭据', effect: 'destructive' },
  'community.user.save': { name: '保存社区用户' },
  'community.user.remove': { name: '删除社区用户', effect: 'destructive' },
  'community.archive.import': { name: '导入抽卡记录' },
  'community.archive.fetch': { name: '读取官方抽卡记录' },
  'community.archive.heybox': { name: '导入小黑盒寻访记录' },
  'community.archive.heybox-revoke': { name: '撤销小黑盒寻访记录', effect: 'destructive' },
  'community.endfield.sync': { name: '同步终末地资料库' },
}

const sign = { id: 'community.run', label: '签到', visibleWhen: { key: 'canSign', equals: true } }
const refreshActivity = { id: 'community.activity.refresh', label: '刷新游戏信息', visibleWhen: { key: 'enabled', equals: true } }
const toggleRole = { id: 'community.toggle', label: '切换启用' }
const signColumns = [
  ...columns(['name', '角色'], ['game', '游戏'], ['serverLabel', '区服']), { key: 'enabled', label: '启用', toggle: toggleRole.id },
  ...columns(['dailyAt', '每日签到时间'], ['status', '最近签到'], ['message', '结果']),
]
const activityColumns = columns(['name', '角色'], ['game', '游戏'], ['provider', '渠道'], ['activityStatus', '更新状态'],
  ['activityTime', '数据采集时间'], ['activitySummary', '数据摘要'])
const credentialColumns = columns(['name', '凭据'], ['channel', '渠道'], ['roleCount', '游戏角色数'])
const credentialActions = [{ label: '管理', href: `${credentialsPath}/{id}` }]
const roleActions = [sign, { label: '管理', href: `${accountBase}/{id}` }]
const officialLogin = new Map([
  ['miyoushe', 'https://www.miyoushe.com/'],
  ['skland', 'https://www.skland.com/'],
  ['cloud-genshin', 'https://ys.mihoyo.com/cloud/'],
  ['kuro', 'https://www.kurobbs.com/'],
  ['jiaojiaojiao', 'https://dnabbs.yingxiong.com/'],
  ['taygedo', 'https://www.tajiduo.com/'],
])

function loginLinks(channel: ChannelRow): Page['links'] {
  const href = officialLogin.get(channel.id)
  return href ? [{ label: `打开${channel.title}官方登录`, href, external: true }] : []
}

function decode(segment: string) {
  try { return decodeURIComponent(segment) } catch { return undefined }
}

function credentialForm(channel: ChannelRow, options: { existing?: CredentialRow; user?: UserRow; users?: UserRow[]; legacyProfile?: CommunityProvider } = {}): Component {
  const { existing, user, users, legacyProfile } = options
  const fields = [field('name', '凭据称呼', { required: true }), field('credential', '社区凭据', {
    kind: 'password', required: !existing,
    hint: existing ? `${channel.credentialHint} 留空将保留当前凭据。` : channel.credentialHint,
  })]
  if (!existing && !user && users?.length) fields.unshift(field('userId', '所属用户', {
    kind: 'select', options: users.map(user => ({ label: user.name, value: user.id })),
    hint: '留空会创建同名用户。',
  }))
  return {
    type: 'form', title: '社区凭据配置', action: 'community.credential.save', submitLabel: '保存凭据',
    successHref: existing ? credentialHref(existing.id) : `${credentialsPath}/{id}${legacyProfile ? `/roles/new/${encodeURIComponent(legacyProfile.id)}` : ''}`,
    fixed: { channelId: channel.id, ...(user ? { userId: user.id } : {}), ...(existing ? { id: existing.id } : {}) },
    fields,
    initial: { name: existing?.name ?? defaultCredentialName(channel.title) },
  }
}

function roleForm(profile: CommunityProvider, credential: CredentialRow, existing?: AccountRow, alternatives: CredentialRow[] = []): Component {
  const fields: Field[] = [field('name', '角色称呼', { required: true })]
  if (profile.roleRequired) fields.push(field('roleUid', '角色 UID', { required: true }))
  let defaultServer: string | undefined
  if (profile.serverRequired) {
    if (profile.serverOptions?.length) {
      const options = [...profile.serverOptions]
      if (existing?.server && !options.some(option => option.value === existing.server)) {
        options.push({ label: existing.server, value: existing.server })
      }
      defaultServer = existing?.server ?? options[0]?.value
      fields.push(field('server', '区服', {
        kind: 'select', required: true, options, default: defaultServer,
        hint: profile.serverHint ?? '请选择该角色所属的区服。',
      }))
    } else {
      fields.push(field('server', '区服', {
        required: true, hint: profile.serverHint ?? '填写社区渠道使用的区服标识。',
      }))
    }
  }
  if (alternatives.length > 1) fields.unshift(field('credentialId', '所属凭据', {
    kind: 'select', required: true,
    options: alternatives.map(item => ({ label: item.userName ? `${item.userName} · ${item.name}` : item.name, value: item.id })),
  }))
  return {
    type: 'form', title: '游戏角色配置', action: 'community.save', submitLabel: '保存角色',
    successHref: existing ? accountHref(existing.id) : credentialHref(credential.id),
    fixed: { profileId: profile.id, ...(existing ? { id: existing.id } : { credentialId: credential.id }) },
    fields,
    initial: existing ? {
      name: existing.name, credentialId: credential.id, roleUid: existing.roleUid, server: existing.server,
    } : { name: defaultRoleName(profile.title), server: defaultServer },
  }
}

function profileChoices(channel: ChannelRow, base: string): Component {
  return {
    type: 'choices', title: '支持的游戏',
    items: channel.profiles.map(profile => ({
      label: profile.title, href: `${base}/${encodeURIComponent(profile.id)}`,
      ...(profile.activity ? { tag: '支持游戏信息' } : {}),
    })),
  }
}

function userForm(user?: UserRow): Component {
  return {
    type: 'form', title: '社区用户配置', action: 'community.user.save', submitLabel: '保存用户',
    successHref: user ? userHref(user.id) : `${userBase}/{id}`,
    fixed: user ? { id: user.id } : undefined, initial: { name: user?.name ?? defaultUserName },
    fields: [field('name', '用户称呼', { required: true })],
  }
}

export function communityPages(ctx: Context, community: CommunitySignIn, publish: () => void = () => {}) {
  const registry = ui(ctx)
  const account = (id?: string) => id ? community.list().find(row => row.id === id) : undefined
  const profile = (id?: string) => id ? community.profiles().find(entry => entry.id === id) : undefined
  const channel = (id?: string) => community.channels().find(entry => entry.id === id)
  const accounts = (input: Input) => {
    const id = text(input, 'id', '账号 ID', false)
    const userId = text(input, 'userId', '用户 ID', false)
    const credentialId = text(input, 'credentialId', '凭据 ID', false)
    const known = new Set(community.profiles().map(profile => profile.id))
    return community.list().filter(row => (!id || row.id === id) && (!userId || row.userId === userId)
      && (!credentialId || row.credentialId === credentialId))
      .map(row => ({ ...row, canSign: row.enabled && row.canSign && known.has(row.profileId) }))
  }
  const loginActions = (channelId: string, path: string, update = false, primary = true): NonNullable<Page['links']> => {
    if (community.supportsQrLogin(channelId)) return [{ label: update ? '扫码更新凭据' : '扫码登录获取凭据', href: `${path}/qr`, primary }]
    if (community.supportsSmsLogin(channelId)) return [{ label: update ? '短信更新凭据' : '短信登录获取凭据', href: `${path}/sms`, primary }]
    return []
  }
  const resolveLoginContext = (path: string, method: 'qr' | 'sms') => {
    const suffix = `/${method}`
    if (!path.endsWith(suffix)) return
    const base = path.slice(0, -suffix.length)
    const sms = method === 'sms'
    const supports = (id: string) => sms ? community.supportsSmsLogin(id) : community.supportsQrLogin(id)
    const loginDescription = sms ? '完成人机验证后接收短信，登录成功后自动加密保存凭据。' : '使用官方手机客户端扫描二维码，确认后自动获取并加密保存凭据。'
    const updateMatch = /^\/community\/credentials\/([^/]+)$/.exec(base)
    if (updateMatch) {
      const credentialId = decode(updateMatch[1])
      const stored = credentialId ? community.credential(credentialId) : undefined
      const selected = stored ? channel(stored.channelId) : undefined
      if (!stored || !selected || !supports(selected.id)) return
      const parent = credentialHref(stored.id)
      return {
        mode: 'update' as const,
        channelId: selected.id,
        channel: selected.title,
        credential: { id: stored.id, name: stored.name, userId: stored.userId, userName: stored.userName },
        users: [] as Array<{ id: string; name: string }>,
        parent,
        manualHref: `${parent}/edit`,
        title: `${sms ? '短信' : '扫码'}更新 · ${stored.name}`,
        description: sms ? '登录成功后将加密更新此凭据，关联的游戏角色和签到计划会保留。'
          : '重新扫码后将自动替换并加密保存此凭据，原有游戏角色与签到计划保持不变。',
      }
    }
    const userMatch = /^\/community\/users\/([^/]+)\/credentials\/([^/]+)$/.exec(base)
    if (userMatch) {
      const userId = decode(userMatch[1])
      const user = userId ? community.user(userId) : undefined
      const rawId = decode(userMatch[2])
      const selected = channel(rawId)
      const legacyProfile = selected ? undefined : profile(rawId)
      const item = selected ?? community.channels().find(entry => entry.profiles.some(entryProfile => entryProfile.id === legacyProfile?.id))
      if (!user || !item || !supports(item.id)) return
      const manualHref = `${userHref(user.id)}/credentials/${encodeURIComponent(rawId ?? item.id)}`
      return {
        mode: 'create' as const,
        channelId: item.id,
        channel: item.title,
        user: { id: user.id, name: user.name },
        users: [] as Array<{ id: string; name: string }>,
        legacyProfileId: legacyProfile?.id,
        parent: manualHref,
        manualHref,
        title: `${item.title}${sms ? '短信' : '扫码'}登录`,
        description: loginDescription,
      }
    }
    const newMatch = /^\/community\/(?:credentials|accounts)\/new\/([^/]+)$/.exec(base)
    if (newMatch) {
      const rawId = decode(newMatch[1])
      const selected = channel(rawId)
      const legacyProfile = selected ? undefined : profile(rawId)
      const item = selected ?? community.channels().find(entry => entry.profiles.some(entryProfile => entryProfile.id === legacyProfile?.id))
      if (!item || !supports(item.id)) return
      return {
        mode: 'create' as const,
        channelId: item.id,
        channel: item.title,
        users: community.users().map(user => ({ id: user.id, name: user.name })),
        legacyProfileId: legacyProfile?.id,
        parent: base,
        manualHref: base,
        title: `${item.title}${sms ? '短信' : '扫码'}登录`,
        description: loginDescription,
      }
    }
  }
  const credentialLoginPage = (path: string, method: 'qr' | 'sms'): Page | undefined => {
    const context = resolveLoginContext(path, method)
    if (!context) return
    return {
      id: `community-credential-${method}`, path, nav: false, parent: context.parent, title: context.title, icon: 'community',
      description: context.description, view: method === 'qr' ? 'builtin:community-qr' : 'builtin:community-sms',
      links: [{ label: '改为手动填写', href: context.manualHref }], components: [],
    }
  }
  const createCredential = (path: string, base: string, parent: string, user?: UserRow): Page | undefined => {
    if (path === base) return {
      id: 'community-new', path, nav: false, parent, title: '添加社区凭据', icon: 'community',
      components: [{
        type: 'choices', title: '社区渠道',
        items: community.channels().map(item => ({ label: item.title, href: `${base}/${encodeURIComponent(item.id)}` })),
      }],
    }
    if (!path.startsWith(`${base}/`)) return
    const rest = path.slice(base.length + 1)
    if (rest.endsWith('/qr')) return credentialLoginPage(path, 'qr')
    if (rest.endsWith('/sms')) return credentialLoginPage(path, 'sms')
    const id = decode(rest)
    const selected = channel(id)
    const legacyProfile = selected ? undefined : profile(id)
    const item = selected ?? community.channels().find(entry => entry.profiles.some(profile => profile.id === legacyProfile?.id))
    if (!item) return
    const links: NonNullable<Page['links']> = [
      ...loginActions(item.id, path),
      ...(loginLinks(item) ?? []),
    ]
    return {
      id: 'community-credential-new', path, nav: false, parent: base, title: `添加${item.title}凭据`, icon: 'community',
      description: community.supportsQrLogin(item.id)
        ? '推荐使用扫码登录自动获取并加密保存凭据，也可以在官网登录后手动填写。'
        : community.supportsSmsLogin(item.id) ? '可通过短信登录获取凭据，也可以手动填写已有凭据。' : '官网登录后，请回到这里填写授权凭据。',
      links, components: [credentialForm(item, { user, users: user ? undefined : community.users(), legacyProfile })],
    }
  }

  const workbench = () => {
    const known = new Set(community.profiles().map(item => item.id))
    const rolesByCredential = new Map<string, Array<AccountRow & {
      canSign: boolean
      lastAttemptTime?: string
      activityNote?: string
      metrics: CommunityMetric[]
    }>>()
    for (const row of community.list()) {
      const record = community.activity(row.id)
      const enriched = {
        ...row,
        canSign: row.enabled && row.canSign && known.has(row.profileId),
        supportsSign: row.canSign,
        lastAttemptTime: record?.time,
        activityNote: record?.message,
        metrics: record?.metrics ?? [],
      }
      const list = rolesByCredential.get(row.credentialId)
      if (list) list.push(enriched)
      else rolesByCredential.set(row.credentialId, [enriched])
    }
    return {
      gachaEnabled: community.gachaEnabled,
      channels: community.channels().map(item => ({
        id: item.id,
        title: item.title,
        credentialHint: item.credentialHint,
        supportsQr: community.supportsQrLogin(item.id),
        supportsSms: community.supportsSmsLogin(item.id),
        supportsPassword: community.supportsPasswordLogin(item.id),
        supportsSync: community.supportsRoleSync(item.id),
        officialLoginUrl: officialLogin.get(item.id),
        profiles: item.profiles.map(itemProfile => ({
          id: itemProfile.id,
          title: itemProfile.title,
          roleRequired: Boolean(itemProfile.roleRequired),
          serverRequired: Boolean(itemProfile.serverRequired),
          serverHint: itemProfile.serverHint,
          serverOptions: itemProfile.serverOptions,
          canReadActivity: Boolean(itemProfile.activity),
        })),
      })),
      users: community.users().map(user => ({ id: user.id, name: user.name, credentialCount: user.credentialCount })),
      credentials: community.credentials().map(stored => ({
        ...stored,
        supportsQr: community.supportsQrLogin(stored.channelId),
        supportsSms: community.supportsSmsLogin(stored.channelId),
        supportsPassword: community.supportsPasswordLogin(stored.channelId),
        supportsSync: community.supportsRoleSync(stored.channelId),
        officialLoginUrl: officialLogin.get(stored.channelId),
        roles: rolesByCredential.get(stored.id) ?? [],
      })),
    }
  }

  registry.scope(ctx, {
    id: 'community', path: root, title, icon: 'community',
    description: '按平台凭据管理名下多游戏与多区服角色，集中查看每日签到与实时便笺。',
    view: 'builtin:community',
    links: [{ label: calendarRoute.title, href: calendarRoute.path }, { label: '抽卡档案', href: `${root}/archives` },
      { label: '终末地资料库', href: `${root}/endfield` }, { label: '添加用户', href: `${userBase}/new` }],
    components: [],
  }, {
    'community.workbench': workbench,
    'community.calendar.games': () => community.calendar.games(),
    'community.calendar.events': input => community.calendar.get(text(input, 'game', '游戏')),
    'community.archive.games': () => [...archiveGames].map(([id, label]) => ({ id, label })),
    'community.archive.list': input => community.archive.list(text(input, 'game', '游戏'), text(input, 'uid', '角色 UID', false),
      text(input, 'pool', '卡池', false), Math.max(1, Number.isInteger(input.page) ? Number(input.page) : 1)),
    'community.archive.export': input => community.archive.export(text(input, 'game', '游戏'), text(input, 'uid', '角色 UID', false)),
    'community.endfield.status': () => community.wiki.status(),
    'community.endfield.search': input => community.wiki.search(text(input, 'query', '关键词', false), text(input, 'kind', '分类', false),
      Math.max(1, Number.isInteger(input.page) ? Number(input.page) : 1)),
    'community.list': () => community.list(),
    'community.users': () => community.users().map(user => ({ ...user, providerSummary: user.providers.join('、') })),
    'community.credentials': input => community.credentials(text(input, 'userId', '用户 ID', false) || undefined),
    'community.accounts': accounts,
    'community.activity-list': input => {
      const id = text(input, 'id', '账号 ID', false)
      const rows = community.list().filter(row => row.canReadActivity && (!id || row.id === id))
      return id ? rows.map(row => {
        const record = community.activity(row.id)
        return { ...row, lastAttemptTime: record?.time, activityNote: record?.message }
      }) : rows
    },
    'community.activity-metrics': input => community.activity(idOf(input))?.metrics ?? [],
    'community.qr.context': input => {
      const path = text(input, 'path', '页面路径')
      const context = resolveLoginContext(path, 'qr')
      if (!context) throw new Error('当前页面不支持扫码登录')
      return context
    },
    'community.sms.context': input => {
      const context = resolveLoginContext(text(input, 'path', '页面路径'), 'sms')
      if (!context) throw new Error('当前页面不支持短信登录')
      return context
    },
  }, {
    'community.qr.start': input => community.startQrLogin({
      id: text(input, 'id', '凭据 ID', false) || undefined,
      userId: text(input, 'userId', '用户 ID', false) || undefined,
      channelId: text(input, 'channelId', '社区渠道', false) || undefined,
      name: text(input, 'name', '凭据称呼', false) || undefined,
    }),
    'community.qr.poll': async input => {
      const result = await community.pollQrLogin(text(input, 'sessionId', '扫码会话 ID'))
      if (result.status === 'confirmed') publish()
      return result
    },
    'community.qr.cancel': input => {
      community.cancelQrLogin(text(input, 'sessionId', '扫码会话 ID'))
      return { ok: true }
    },
    'community.sms.start': input => community.startSmsLogin({
      id: text(input, 'id', '凭据 ID', false) || undefined,
      userId: text(input, 'userId', '用户 ID', false) || undefined,
      channelId: text(input, 'channelId', '社区渠道', false) || undefined,
      name: text(input, 'name', '凭据称呼', false) || undefined,
      phone: text(input, 'phone', '手机号'),
    }),
    'community.sms.send': input => community.sms.send(text(input, 'sessionId', '短信登录会话 ID'), input.verification),
    'community.sms.login': input => community.sms.login(text(input, 'sessionId', '短信登录会话 ID'), text(input, 'smsCode', '短信验证码')),
    'community.sms.cancel': input => { community.sms.cancel(text(input, 'sessionId', '短信登录会话 ID')) },
    'community.missions.run': input => community.runMiyousheMissions(idOf(input)),
    'community.missions.verify': input => community.runMiyousheMissions(idOf(input), {
      sessionId: text(input, 'sessionId', '验证会话 ID'), proof: input.proof,
    }),
    'community.missions.cancel': input => community.cancelMiyousheMissions(idOf(input), text(input, 'sessionId', '验证会话 ID')),
    'community.credential.move': input => community.moveCredential(idOf(input), text(input, 'target', '目标凭据 ID'), input.after === true),
    'community.password.login': input => community.loginByPassword({
      id: text(input, 'id', '凭据 ID', false) || undefined,
      userId: text(input, 'userId', '用户 ID', false) || undefined,
      name: text(input, 'name', '凭据称呼', false) || undefined,
      username: text(input, 'username', '账号'),
      password: typeof input.password === 'string' ? input.password : '',
    }),
    'community.archive.import': input => community.archive.import(text(input, 'payload', '抽卡 JSON'), text(input, 'game', '游戏')),
    'community.archive.heybox': input => community.archive.importHeybox(text(input, 'payload', '小黑盒响应'),
      text(input, 'boxId', '小黑盒 ID'), text(input, 'uid', '终末地角色 UID')),
    'community.archive.heybox-revoke': input => community.archive.revokeHeybox(text(input, 'uid', '终末地角色 UID')),
    'community.archive.fetch': input => community.syncGachaLink(text(input, 'game', '游戏'), text(input, 'source', '官方抽卡链接'),
      text(input, 'uid', '角色 UID', false), Number(input.timezone ?? 8), Number(input.pages ?? 20)),
    'community.endfield.sync': () => community.wiki.sync(),
    'community.credential.sync-roles': async input => {
      const result = await community.syncCredentialRoles(text(input, 'id', '凭据 ID'))
      if (result.added > 0 || result.updated > 0) publish()
      return result
    },
    'community.user.save': input => community.saveUser({
      id: text(input, 'id', '用户 ID', false) || undefined,
      name: text(input, 'name', '用户称呼'),
    }),
    'community.user.remove': async input => {
      if (input.confirmed !== true) throw new Error('请确认删除社区用户')
      await community.removeUser(text(input, 'id', '用户 ID'))
    },
    'community.credential.save': input => community.saveCredential({
      id: text(input, 'id', '凭据 ID', false) || undefined,
      userId: text(input, 'userId', '用户 ID', false) || undefined,
      channelId: text(input, 'channelId', '社区渠道', false) || undefined,
      name: text(input, 'name', '凭据称呼'),
      credential: text(input, 'credential', '社区凭据', false) || undefined,
    }),
    'community.credential.remove': async input => {
      if (input.confirmed !== true) throw new Error('请确认删除社区凭据')
      await community.removeCredential(text(input, 'id', '凭据 ID'))
    },
    'community.save': input => community.save({
      id: text(input, 'id', '账号 ID', false) || undefined,
      credentialId: text(input, 'credentialId', '凭据 ID', false) || undefined,
      userId: text(input, 'userId', '用户 ID', false) || undefined,
      profileId: text(input, 'profileId', '游戏', false) || undefined,
      name: text(input, 'name', '角色称呼'),
      credential: text(input, 'credential', '社区凭据', false) || undefined,
      roleUid: text(input, 'roleUid', '角色 UID', false) || undefined,
      server: text(input, 'server', '区服', false) || undefined,
    }),
    'community.run': async input => {
      const result = await community.run(idOf(input))
      return {
        status: signLabels[result.status], time: result.time, summary: result.message, gainSeconds: result.gainSeconds,
        message: result.status === 'failed' || result.status === 'verification' ? '已记录签到结果' : result.message,
      }
    },
    'community.run-all': async () => {
      const rows = await community.runAll()
      if (rows.length) publish()
      const failed = rows.filter(row => row.status === 'failed' || row.status === 'verification').length
      return { processed: rows.length, failed, message: rows.length ? `已处理 ${rows.length} 项签到，${failed} 项需检查` : '没有启用的社区签到项目' }
    },
    [toggleRole.id]: input => {
      const { value } = input
      if (value !== undefined && typeof value !== 'boolean') throw new Error('启用状态必须为布尔值')
      return community.toggle(idOf(input), value)
    },
    'community.schedule': input => community.schedule(idOf(input), input.daily === true ? text(input, 'time', '签到时间') : undefined),
    'community.remove': async input => {
      if (input.confirmed !== true) throw new Error('请确认删除社区账号')
      await community.remove(idOf(input))
    },
    'community.activity.refresh': async input => {
      const result = await community.refreshActivity(idOf(input))
      return { status: result.status, time: result.time, message: result.status === 'success' ? '游戏信息已更新' : '已记录游戏信息更新结果' }
    },
  }, {
    operations,
    queries: {
      'community.calendar.games': calendarAccess,
      'community.calendar.events': calendarAccess,
    },
  })

  if (community.gachaEnabled) registry.scope(ctx, {
    id: 'community-gacha', path: '/community/gacha', parent: root, title: '明日方舟寻访记录', icon: 'community', nav: false,
    view: 'builtin:community-gacha', components: [],
  }, {
    'community.gacha.roles': () => community.gachaRoles(),
    'community.gacha.records': input => community.queryGacha(idOf(input), text(input, 'pool', '寻访卡池', false), Number(input.page ?? 1)),
  }, {
    'community.gacha.sync': async input => {
      const result = await community.syncGacha(idOf(input))
      if (result.added) publish()
      return result
    },
  }, { operations: { 'community.gacha.sync': { name: '同步明日方舟寻访记录' } } })

  registry.pageRoutes(ctx, (path, actor) => {
    if (path !== calendarRoute.path) return
    const delegated = actor?.role === 'user'
    return {
      id: 'community-calendar', path, nav: delegated, parent: delegated ? undefined : root, title: calendarRoute.title, icon: 'calendar',
      view: 'builtin:community-calendar', components: [],
    }
  }, { routes: [calendarRoute], match: path => path === calendarRoute.path ? calendarAccess : undefined })

  registry.pageRoutes(ctx, path => {
    if (path === `${root}/archives`) return {
      id: 'community-archives', path, nav: false, parent: root, title: '抽卡档案', icon: 'community',
      view: 'builtin:community-archives', components: [],
      links: community.gachaEnabled ? [{ label: '明日方舟寻访记录', href: `${root}/gacha` }] : [],
    }
    if (path === `${root}/endfield`) return {
      id: 'community-endfield', path, nav: false, parent: root, title: '终末地资料库', icon: 'community',
      view: 'builtin:community-endfield', components: [],
    }
    if (path === credentialsPath) return {
      id: 'community-credentials', path, nav: false, parent: root, title: '账号与凭据', icon: 'community',
      description: '管理社区用户、扫码或手动绑定的渠道凭据，并同步游戏角色。',
      links: [{ label: '添加用户', href: `${userBase}/new` }, { label: '添加凭据', href: `${credentialsPath}/new`, primary: true }],
      components: [{
        type: 'table', title: '社区凭据', query: 'community.credentials',
        columns: [...columns(['userName', '所属用户']), ...credentialColumns], rowActions: credentialActions,
      }, {
        type: 'table', title: '社区用户', query: 'community.users',
        columns: columns(['name', '用户'], ['providerSummary', '社区渠道'], ['credentialCount', '凭据数量']),
        rowActions: [{ label: '管理凭据', href: `${userBase}/{id}` }],
      }],
    }

    const newCredential = createCredential(path, `${credentialsPath}/new`, credentialsPath)
      ?? createCredential(path, `${accountBase}/new`, credentialsPath)
    if (newCredential) return newCredential

    const credentialMatch = /^\/community\/credentials\/([^/]+)(?:\/(.*))?$/.exec(path)
    if (credentialMatch) {
      const credentialId = decode(credentialMatch[1])
      const stored = credentialId ? community.credential(credentialId) : undefined
      if (!stored) return
      const selected = channel(stored.channelId)
      const parent = credentialHref(stored.id)
      const newRolePath = `${parent}/roles/new`
      const child = credentialMatch[2]
      const descriptor = { path, nav: false, icon: 'community', description: stored.userName ? `${stored.channel} · 用户：${stored.userName}` : stored.channel } satisfies Partial<Page>
      if (!child) {
        const onlyGame = selected?.profiles.length === 1 ? selected.profiles[0] : undefined
        return {
          ...descriptor, id: 'community-credential', parent: credentialsPath, title: stored.name,
          links: [
            ...(selected?.profiles.length ? [{ label: '添加游戏角色', primary: true,
              href: onlyGame ? `${newRolePath}/${encodeURIComponent(onlyGame.id)}` : newRolePath }] : []),
            ...(selected ? loginActions(selected.id, parent, true, false) : []),
            ...(selected ? [{ label: '编辑凭据', href: `${parent}/edit` }] : []),
            ...(stored.roleCount ? [] : [{ label: '删除凭据', href: `${parent}/remove` }]),
          ],
          components: [
            ...(selected && community.supportsRoleSync(selected.id) ? [{
              type: 'form' as const, title: '同步绑定角色', action: 'community.credential.sync-roles',
              submitLabel: '一键同步绑定角色', fixed: { id: stored.id }, fields: [],
            }] : []),
            {
              type: 'table', title: '游戏角色', query: 'community.accounts', queryInput: { credentialId: stored.id },
              columns: signColumns, rowActions: roleActions,
            },
          ],
        }
      }
      if (child === 'qr' || child === 'sms') return credentialLoginPage(path, child)
      if (child === 'edit' && selected) return {
        ...descriptor, id: 'community-credential-edit', parent, title: '编辑社区凭据',
        links: [
          ...loginActions(selected.id, parent, true),
          ...(loginLinks(selected) ?? []),
        ],
        components: [credentialForm(selected, { existing: stored })],
      }
      if (child === 'remove' && !stored.roleCount) return {
        ...descriptor, id: 'community-credential-remove', parent, title: '删除社区凭据', components: [{
          type: 'form', title: '确认删除', action: 'community.credential.remove', submitLabel: '删除凭据', successHref: credentialsPath,
          fixed: { id: stored.id }, fields: [field('confirmed', `确认删除凭据「${stored.name}」`, { kind: 'boolean' })],
        }],
      }
      if (child === 'roles/new' && selected) return {
        ...descriptor, id: 'community-role-new', parent, title: '添加游戏角色',
        components: [profileChoices(selected, newRolePath)],
      }
      if (child.startsWith('roles/new/') && selected) {
        const profileId = decode(child.slice('roles/new/'.length))
        const game = selected.profiles.find(profile => profile.id === profileId)
        if (game) return {
          ...descriptor, id: 'community-role-profile', parent: selected.profiles.length === 1 ? parent : newRolePath,
          title: `添加${game.title}角色`, components: [roleForm(game, stored)],
        }
      }
      return
    }

    if (path === `${userBase}/new`) return {
      id: 'community-user-new', path, nav: false, parent: credentialsPath, title: '添加社区用户', icon: 'community',
      components: [userForm()],
    }
    const userMatch = /^\/community\/users\/([^/]+)(?:\/(.*))?$/.exec(path)
    if (userMatch) {
      const id = decode(userMatch[1])
      const user = id && community.user(id)
      if (!user) return
      const parent = userHref(user.id)
      const base = `${parent}/credentials`
      switch (userMatch[2]) {
        case undefined: return {
          id: 'community-user', path, nav: false, parent: credentialsPath, title: user.name, icon: 'community',
          links: [{ label: '添加凭据', href: base, primary: true }, { label: '编辑用户', href: `${parent}/edit` },
            ...(user.credentialCount ? [] : [{ label: '删除用户', href: `${parent}/remove` }])],
          components: [{
            type: 'table', title: '社区凭据', query: 'community.credentials', queryInput: { userId: user.id },
            columns: credentialColumns, rowActions: credentialActions,
          }, {
            type: 'table', title: '游戏角色', query: 'community.accounts', queryInput: { userId: user.id },
            columns: [...columns(['credentialName', '所属凭据']), ...signColumns], rowActions: roleActions,
          }],
        }
        case 'edit': return {
          id: 'community-user-edit', path, nav: false, parent, title: '编辑社区用户', icon: 'community',
          components: [userForm(user)],
        }
        case 'remove': return user.credentialCount ? undefined : {
          id: 'community-user-remove', path, nav: false, parent, title: '删除社区用户', icon: 'community',
          components: [{
            type: 'form', title: '确认删除', action: 'community.user.remove', submitLabel: '删除用户', successHref: credentialsPath,
            fixed: { id: user.id }, fields: [field('confirmed', `确认删除用户「${user.name}」`, { kind: 'boolean' })],
          }],
        }
        default: return createCredential(path, base, parent, user)
      }
    }

    if (path === activityBase) {
      return {
        id: 'community-activity', path, nav: false, parent: root, title: '游戏信息', icon: 'community',
        description: '查看各游戏角色最近一次获取的体力与日常进度。',
        components: [{
          type: 'table', title: '可查询游戏信息的账号', query: 'community.activity-list',
          columns: [...columns(['userName', '所属用户']), ...activityColumns],
          rowActions: [{ label: '查看数据', href: `${activityBase}/{id}` }, refreshActivity],
        }],
      }
    }
    const activity = /^\/community\/activity\/([^/]+)$/.exec(path)
    if (activity) {
      const entry = account(decode(activity[1]))
      if (!entry?.canReadActivity) return
      return {
        id: 'community-activity-detail', path, nav: false, parent: activityBase, title: `${entry.name} · 游戏信息`, icon: 'community',
        description: `${entry.game} · ${entry.provider}`,
        links: [{ label: '账号与签到', href: accountHref(entry.id) }],
        components: [
          { type: 'metrics', title: '游戏数据', query: 'community.activity-metrics', queryInput: { id: entry.id } },
          { type: 'table', title: '更新记录', query: 'community.activity-list', queryInput: { id: entry.id },
            columns: columns(['activityStatus', '更新状态'], ['lastAttemptTime', '最近尝试'],
              ['activityTime', '当前数据采集时间'], ['activityNote', '结果']), rowActions: [refreshActivity] },
        ],
      }
    }

    const match = /^\/community\/accounts\/([^/]+)(?:\/(edit|schedule|remove))?$/.exec(path)
    const entry = match && account(decode(match[1]))
    if (!match || !entry) return
    const provider = profile(entry.profileId)
    const parent = accountHref(entry.id)
    const stored = community.credential(entry.credentialId)
    const descriptor = { path, nav: false, icon: 'community', description: `${entry.game} · ${entry.provider}` } satisfies Partial<Page>
    switch (match[2]) {
      case 'edit': {
        if (!provider || !stored) return
        const alternatives = community.credentials().filter(item => item.channelId === stored.channelId)
          .sort((a, b) => Number(b.userId === stored.userId) - Number(a.userId === stored.userId))
        return {
          ...descriptor, id: 'community-account-edit', parent, title: '编辑游戏角色',
          components: [roleForm(provider, stored, entry, alternatives)],
        }
      }
      case 'schedule': return !entry.canSign ? undefined : {
        ...descriptor, id: 'community-account-schedule', parent, title: '每日签到计划', components: [{
          type: 'form', title: '自动签到', action: 'community.schedule', submitLabel: '保存计划', successHref: parent,
          fixed: { id: entry.id }, initial: { daily: Boolean(entry.dailyAt), time: entry.dailyAt },
          fields: [
            field('daily', '启用每日自动签到', { kind: 'boolean' }),
            field('time', '签到时间（北京时间，HH:MM）', {
              required: true, visibleWhen: { key: 'daily', equals: true },
              hint: '每日自动尝试一次。后端在设定时间后启动时会补跑。',
            }),
          ],
        }],
      }
      case 'remove': return {
        ...descriptor, id: 'community-account-remove', parent, title: '删除游戏角色', components: [{
          type: 'form', title: '确认删除', action: 'community.remove', submitLabel: '删除角色', successHref: root,
          fixed: { id: entry.id }, fields: [field('confirmed', '确认删除此角色及其签到和游戏信息记录', { kind: 'boolean' })],
        }],
      }
      default: return {
        ...descriptor, id: 'community-account', parent: root, title: entry.name, links: [
          ...(provider && stored ? [{ label: '编辑角色', href: `${parent}/edit`, primary: true }] : []),
          ...(entry.canSign ? [{ label: '每日签到计划', href: `${parent}/schedule` }] : []),
          ...(entry.canReadActivity ? [{ label: '游戏信息', href: activityHref(entry.id) }] : []),
          { label: '删除角色', href: `${parent}/remove` },
        ],
        components: [{
          type: 'table', title: '签到状态', query: 'community.accounts', queryInput: { id: entry.id },
          columns: [...columns(['userName', '所属用户'], ['credentialName', '所属凭据']), ...signColumns.slice(1), ...columns(['time', '签到时间']),
            ...(entry.roleUid ? columns(['roleUid', '角色 UID']) : [])],
          rowActions: [sign, toggleRole],
        }],
      }
    }
  })
}
