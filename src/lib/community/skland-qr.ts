import { constants, createCipheriv, createHash, publicEncrypt, randomUUID } from 'node:crypto'
import { setTimeout as wait } from 'node:timers/promises'
import { gzipSync } from 'node:zlib'
import { encryptDesEcbBase64 } from './des.ts'
import type { QrPollResult } from './miyoushe-qr.ts'
import { ProviderError, providerObject, readProviderJson, type ProviderContext } from './provider.ts'
import { sklandProviders } from './skland.ts'

const appCode = '4ca99fa6b56cc2ba'
const deviceProfileUrl = 'https://fp-it.portal101.cn/deviceprofile/v4'
const scanCreateUrl = 'https://as.hypergryph.com/general/v1/gen_scan/login'
const scanStatusUrl = 'https://as.hypergryph.com/general/v1/scan_status'
const scanTokenUrl = 'https://as.hypergryph.com/user/auth/v1/token_by_scan_code'
const grantCodeUrl = 'https://as.hypergryph.com/user/oauth2/v2/grant'
const credByCodeUrl = 'https://zonai.skland.com/web/v1/user/auth/generate_cred_by_code'

const smConfig = {
  organization: 'UWXspnCCJN4sfYlNfqps',
  appId: 'default',
  publicKey: 'MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQCmxMNr7n8ZeT0tE1R9j/mPixoinPkeM+k4VGIn/s0k7N5rJAfnZ0eMER+QhwFvshzo0LNmeUkpR8uIlU/GEVr8mN28sKmwd2gpygqj0ePnBmOW4v0ZVwbSYK+izkhVFk2V/doLoMbWy6b+UnA8mkjvg0iYWRByfRsK2gdl7llqCwIDAQAB',
}

const browserEnv = {
  plugins: 'MicrosoftEdgePDFPluginPortableDocumentFormatinternal-pdf-viewer1,MicrosoftEdgePDFViewermhjfbmdgcfjbbpaeojofohoefgiehjai1',
  ua: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0.0.0 Safari/537.36 Edg/129.0.0.0',
  canvas: '259ffe69',
  timezone: -480,
  platform: 'Win32',
  url: 'https://www.skland.com/',
  referer: '',
  res: '1920_1080_24_1.25',
  clientSize: '0_0_1080_1920_1920_1080_1920_1080',
  status: '0011',
}

type DesRule = { isEncrypt: 0 | 1; key?: string; obfuscatedName: string }
const desRules: Record<string, DesRule> = {
  appId: { isEncrypt: 1, key: 'uy7mzc4h', obfuscatedName: 'xx' },
  box: { isEncrypt: 0, obfuscatedName: 'jf' },
  canvas: { isEncrypt: 1, key: 'snrn887t', obfuscatedName: 'yk' },
  clientSize: { isEncrypt: 1, key: 'cpmjjgsu', obfuscatedName: 'zx' },
  organization: { isEncrypt: 1, key: '78moqjfc', obfuscatedName: 'dp' },
  os: { isEncrypt: 1, key: 'je6vk6t4', obfuscatedName: 'pj' },
  platform: { isEncrypt: 1, key: 'pakxhcd2', obfuscatedName: 'gm' },
  plugins: { isEncrypt: 1, key: 'v51m3pzl', obfuscatedName: 'kq' },
  pmf: { isEncrypt: 1, key: '2mdeslu3', obfuscatedName: 'vw' },
  protocol: { isEncrypt: 0, obfuscatedName: 'protocol' },
  referer: { isEncrypt: 1, key: 'y7bmrjlc', obfuscatedName: 'ab' },
  res: { isEncrypt: 1, key: 'whxqm2a7', obfuscatedName: 'hf' },
  rtype: { isEncrypt: 1, key: 'x8o2h2bl', obfuscatedName: 'lo' },
  sdkver: { isEncrypt: 1, key: '9q3dcxp2', obfuscatedName: 'sc' },
  status: { isEncrypt: 1, key: '2jbrxxw4', obfuscatedName: 'an' },
  subVersion: { isEncrypt: 1, key: 'eo3i2puh', obfuscatedName: 'ns' },
  svm: { isEncrypt: 1, key: 'fzj3kaeh', obfuscatedName: 'qr' },
  time: { isEncrypt: 1, key: 'q2t3odsk', obfuscatedName: 'nb' },
  timezone: { isEncrypt: 1, key: '1uv05lj5', obfuscatedName: 'as' },
  tn: { isEncrypt: 1, key: 'x9nzj1bp', obfuscatedName: 'py' },
  trees: { isEncrypt: 1, key: 'acfs0xo4', obfuscatedName: 'pi' },
  ua: { isEncrypt: 1, key: 'k92crp1t', obfuscatedName: 'bj' },
  url: { isEncrypt: 1, key: 'y95hjkoo', obfuscatedName: 'cf' },
  version: { isEncrypt: 0, obfuscatedName: 'version' },
  vpw: { isEncrypt: 1, key: 'r9924ab5', obfuscatedName: 'ca' },
}

export type SklandQrChallenge = {
  ticket: string
  qrUrl: string
  device: string
}

function stringField(value: unknown): string {
  return typeof value === 'string' ? value.trim() : typeof value === 'number' && Number.isFinite(value) ? String(value) : ''
}

function md5(text: string): string {
  return createHash('md5').update(text, 'utf8').digest('hex')
}

function smTimestamp(now: Date): string {
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
}

function generateSmId(now: Date): string {
  const value = `${smTimestamp(now)}${md5(randomUUID())}00`
  return `${value}${md5(`smsk_web_${value}`).slice(0, 14)}0`
}

function computeTn(record: Record<string, unknown>): string {
  return Object.keys(record).sort().map(key => {
    const value = record[key]
    if (typeof value === 'number') return String(Math.trunc(value * 10000))
    if (value && typeof value === 'object' && !Array.isArray(value)) return computeTn(value as Record<string, unknown>)
    return String(value ?? '')
  }).join('')
}

function encryptRsaPublicKey(message: string, publicKeyBase64: string): string {
  const lines = publicKeyBase64.match(/.{1,64}/g) ?? [publicKeyBase64]
  const pem = `-----BEGIN PUBLIC KEY-----\n${lines.join('\n')}\n-----END PUBLIC KEY-----`
  return publicEncrypt({ key: pem, padding: constants.RSA_PKCS1_PADDING }, Buffer.from(message, 'utf8')).toString('base64')
}

function gzipObjectBase64(obj: Record<string, unknown>): string {
  const serialized = JSON.stringify(obj)
  const compressed = Buffer.from(gzipSync(Buffer.from(serialized, 'utf8')))
  if (compressed.length > 9) compressed[9] = 19
  return compressed.toString('base64')
}

function encryptAesCbcHex(message: string, key: string): string {
  const keyBuf = Buffer.alloc(16)
  Buffer.from(key, 'utf8').copy(keyBuf, 0, 0, 16)
  const cipher = createCipheriv('aes-128-cbc', keyBuf, Buffer.from('0102030405060708', 'utf8'))
  return Buffer.concat([cipher.update(message, 'utf8'), cipher.final()]).toString('hex')
}

function hypergryphHeaders(deviceId: string): Record<string, string> {
  return {
    'content-type': 'application/json',
    'user-agent': 'Mozilla/5.0 (Linux; Android 12; SM-A5560 Build/V417IR; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/101.0.4951.61 Safari/537.36; SKLand/1.52.1',
    dId: deviceId,
    'x-requested-with': 'com.hypergryph.skland',
  }
}

export async function fetchSklandDeviceId(context: ProviderContext): Promise<string> {
  const uid = randomUUID()
  const priId = md5(uid).slice(0, 16)
  const ep = encryptRsaPublicKey(uid, smConfig.publicKey)
  const nowMs = context.now.getTime()
  const target: Record<string, unknown> = {
    ...browserEnv,
    vpw: randomUUID(),
    svm: nowMs,
    trees: randomUUID(),
    pmf: nowMs,
    protocol: 102,
    organization: smConfig.organization,
    appId: smConfig.appId,
    os: 'web',
    version: '3.0.0',
    sdkver: '3.0.0',
    box: '',
    rtype: 'all',
    smid: generateSmId(context.now),
    subVersion: '1.0.0',
    time: 0,
  }
  target.tn = md5(computeTn(target))

  const obfuscated: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(target)) {
    const rule = desRules[key]
    if (!rule) {
      obfuscated[key] = value
    } else if (rule.isEncrypt === 1 && rule.key) {
      obfuscated[rule.obfuscatedName] = encryptDesEcbBase64(String(value), rule.key)
    } else {
      obfuscated[rule.obfuscatedName] = value
    }
  }

  const payload = JSON.stringify({
    appId: 'default',
    compress: 2,
    data: encryptAesCbcHex(gzipObjectBase64(obfuscated), priId),
    encode: 5,
    ep,
    organization: smConfig.organization,
    os: 'web',
  })

  let response: Record<string, unknown> = {}
  for (const delay of [0, 1000, 2000]) {
    if (delay > 0) {
      if (context.pause) await context.pause(context.signal)
      else await wait(delay, undefined, { signal: context.signal })
    }
    response = await readProviderJson(context, deviceProfileUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: payload,
    })
    if (response.code !== 1901) break
  }
  if (response.code !== 1100) {
    throw new ProviderError('森空岛设备验证失败，请稍后重试')
  }
  const deviceId = stringField(providerObject(response.detail).deviceId)
  if (!deviceId) throw new ProviderError('森空岛设备验证服务返回的设备 ID 无效')
  return `B${deviceId}`
}

export async function createSklandQrLogin(context: ProviderContext): Promise<SklandQrChallenge> {
  const device = await fetchSklandDeviceId(context)
  const response = await readProviderJson(context, scanCreateUrl, {
    method: 'POST',
    headers: hypergryphHeaders(device),
    body: '{}',
  })
  if (String(response.status) !== '0') throw new ProviderError('创建森空岛扫码登录失败，请稍后重试')
  const data = providerObject(response.data)
  const ticket = stringField(data.scanId)
  const qrUrl = stringField(data.scanUrl)
  if (!ticket || !qrUrl) throw new ProviderError('森空岛扫码登录未返回有效二维码')
  return { ticket, qrUrl, device }
}

async function exchangeScanCode(context: ProviderContext, scanCode: string, device: string): Promise<string> {
  const tokenResp = await readProviderJson(context, scanTokenUrl, {
    method: 'POST',
    headers: hypergryphHeaders(device),
    body: JSON.stringify({ scanCode }),
  })
  if (String(tokenResp.status) !== '0') {
    const message = stringField(tokenResp.msg || tokenResp.message)
    if (message.includes('失效') || message.includes('过期')) throw new ProviderError('森空岛扫码凭证已失效，请重新扫码')
    throw new ProviderError('森空岛扫码换取 Token 失败，请重新扫码')
  }
  const oauthToken = stringField(providerObject(tokenResp.data).token)
  if (!oauthToken) throw new ProviderError('森空岛扫码响应未返回有效 Token')

  const grantResp = await readProviderJson(context, grantCodeUrl, {
    method: 'POST',
    headers: hypergryphHeaders(device),
    body: JSON.stringify({ appCode, token: oauthToken, type: 0 }),
  })
  if (String(grantResp.status) !== '0') throw new ProviderError('获得森空岛授权码失败，请重试')
  const grantCode = stringField(providerObject(grantResp.data).code)
  if (!grantCode) throw new ProviderError('森空岛授权码响应格式无效')

  const credResp = await readProviderJson(context, credByCodeUrl, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0.0.0 Safari/537.36',
      referer: 'https://www.skland.com/',
      origin: 'https://www.skland.com',
      dId: device,
      platform: '3',
      timestamp: String(Math.floor(context.now.getTime() / 1000)),
      vName: '1.0.0',
    },
    body: JSON.stringify({ code: grantCode, kind: 1 }),
  })
  if (String(credResp.code) !== '0') throw new ProviderError('获得森空岛凭据失败，请重试')
  const credData = providerObject(credResp.data)
  const cred = stringField(credData.cred)
  const signToken = stringField(credData.token)
  const userId = stringField(credData.userId)
  if (!cred || !signToken) throw new ProviderError('森空岛凭据响应格式无效')

  return sklandProviders[0].validateCredential(JSON.stringify({
    cred,
    signToken,
    dId: device,
    oauthToken,
    ...(userId ? { userId } : {}),
  }))
}

export async function pollSklandQrLogin(context: ProviderContext, challenge: SklandQrChallenge): Promise<QrPollResult> {
  const url = new URL(scanStatusUrl)
  url.search = new URLSearchParams({ scanId: challenge.ticket }).toString()
  const response = await readProviderJson(context, url, { method: 'GET' })
  if (String(response.status) !== '0') {
    const message = stringField(response.msg || response.message)
    if (message.includes('失效') || message.includes('过期')) return { status: 'expired', message: '二维码已过期，请重新生成' }
    if (message.includes('取消') || message.includes('拒绝')) return { status: 'canceled', message: '登录已取消' }
    if (message.includes('待确认') || message.includes('已扫码')) return { status: 'scanned' }
    return { status: 'waiting' }
  }
  const scanCode = stringField(providerObject(response.data).scanCode)
  if (!scanCode) throw new ProviderError('森空岛扫码已确认，但未返回授权码')
  return { status: 'confirmed', credential: await exchangeScanCode(context, scanCode, challenge.device) }
}
