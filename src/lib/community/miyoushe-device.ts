import { createHash, randomBytes } from 'node:crypto'
import { providerObject, readProviderJson, type ProviderContext } from './provider.ts'

const deviceFpUrl = 'https://public-data-api.mihoyo.com/device-fp/api/getFp'
const deviceLoginUrl = 'https://bbs-api.mihoyo.com/apihub/api/deviceLogin'
const deviceSaveUrl = 'https://bbs-api.mihoyo.com/apihub/api/saveDevice'
const bbsUserAgent = 'Mozilla/5.0 (Linux; Android 12; Unspecified Device) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/103.0.5060.129 Mobile Safari/537.36 miHoYoBBS/2.99.1'
const signSalt = 't0qEgfub6cvueAPgR5m9aQWWVciEer7v'
const deviceModel = 'MI 8 SE'
const deviceName = 'Xiaomi MI 8 SE'

function stringField(value: unknown): string {
  return typeof value === 'string' ? value.trim() : typeof value === 'number' && Number.isFinite(value) ? String(value) : ''
}

function isZeroRetcode(value: unknown): boolean {
  return value === 0 || value === '0'
}

export function deterministicDeviceId(seed: string): string {
  const hash = createHash('sha256').update(`auto-masc:miyoushe:device:${seed}`, 'utf8').digest('hex')
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-4${hash.slice(13, 16)}-a${hash.slice(17, 20)}-${hash.slice(20, 32)}`.toUpperCase()
}

export async function fetchMiyousheDeviceFp(context: ProviderContext, deviceId: string, cookie?: string): Promise<string | undefined> {
  const seedId = randomBytes(8).toString('hex')
  const seedFp = randomBytes(7).toString('hex').slice(0, 13)
  const extFields = {
    userAgent: bbsUserAgent,
    browserScreenSize: 243750,
    maxTouchPoints: 5,
    isTouchSupported: true,
    browserLanguage: 'zh-CN',
    browserPlat: 'Linux armv8l',
    browserTimeZone: 'Asia/Shanghai',
    webGlRender: 'Adreno (TM) 640',
    webGlVendor: 'Qualcomm',
    numOfPlugins: 0,
    listOfPlugins: 'unknown',
    screenRatio: 3,
    deviceMemory: '4',
    hardwareConcurrency: '8',
    cpuClass: 'unknown',
    ifNotTrack: 'unknown',
    ifAdBlock: 0,
    hasLiedResolution: 1,
    hasLiedOs: 0,
    hasLiedBrowser: 0,
  }
  const body = JSON.stringify({
    seed_id: seedId,
    device_id: deviceId.toLowerCase(),
    platform: '5',
    seed_time: String(context.now.getTime()),
    ext_fields: JSON.stringify(extFields),
    app_name: 'account_cn',
    device_fp: seedFp,
  })
  try {
    const headers: Record<string, string> = { 'content-type': 'application/json', 'user-agent': bbsUserAgent }
    if (cookie) headers.cookie = cookie
    const payload = await readProviderJson(context, deviceFpUrl, { method: 'POST', headers, body })
    if (!isZeroRetcode(payload.retcode)) return
    const fp = stringField(providerObject(payload.data).device_fp)
    if (fp && /^[A-Za-z0-9_-]{6,128}$/.test(fp)) return fp
  } catch {
    context.signal.throwIfAborted()
  }
}

export async function registerMiyousheDevice(context: ProviderContext, deviceId: string, deviceFp: string, cookie: string): Promise<void> {
  const baseData = {
    app_version: '2.99.1',
    device_id: deviceId,
    device_name: deviceName,
    os_version: '30',
    platform: 'Android',
  }
  const baseHeaders: Record<string, string> = {
    cookie,
    'x-rpc-client_type': '2',
    'x-rpc-app_version': '2.99.1',
    'x-rpc-sys_version': '12',
    'x-rpc-channel': 'miyousheluodi',
    'x-rpc-device_id': deviceId,
    'x-rpc-device_name': deviceName,
    'x-rpc-device_model': deviceModel,
    'x-rpc-device_fp': deviceFp,
    referer: 'https://app.mihoyo.com',
    'content-type': 'application/json; charset=UTF-8',
    'user-agent': 'okhttp/4.9.3',
  }
  for (const url of [deviceLoginUrl, deviceSaveUrl]) {
    try {
      const registrationId = randomBytes(10).toString('hex').slice(0, 19)
      const body = JSON.stringify({ ...baseData, registration_id: registrationId })
      const timestamp = Math.floor(context.now.getTime() / 1000)
      const nonce = randomBytes(3).toString('hex')
      const digest = createHash('md5').update(`salt=${signSalt}&t=${timestamp}&r=${nonce}&b=${body}&q=`).digest('hex')
      await readProviderJson(context, url, {
        method: 'POST',
        headers: { ...baseHeaders, DS: `${timestamp},${nonce},${digest}` },
        body,
      })
    } catch {
      context.signal.throwIfAborted()
    }
  }
}
