// Protocol reference: Better-MAS-Tools (AGPL-3.0-or-later), app/tools/kuro.py at d6de12d,
// which credits mxyooR/Kuro_login (MIT) for the SMS request contract.
import { randomBytes } from 'node:crypto'
import { ProviderError, providerObject, readProviderJson, type ProviderContext } from './provider.ts'
import { InvalidSmsProof, type SmsDevice, type SmsProvider } from './sms-login.ts'

const captchaId = '3f7e2d848ce0cb7e7d019d621e556ce2'
const captchaFields = ['lot_number', 'pass_token', 'gen_time', 'captcha_output'] as const
function captchaProof(input: unknown) {
  const data = providerObject(input)
  if (data.captcha_id !== undefined && data.captcha_id !== captchaId) throw new InvalidSmsProof('请先完成当前的人机验证')
  const result: Record<string, string> = { captcha_id: captchaId }
  for (const key of captchaFields) {
    const value = data[key]
    if (typeof value !== 'string' || !/^[\x21-\x7e]{1,8192}$/u.test(value)) throw new InvalidSmsProof('请先完成当前的人机验证')
    result[key] = value
  }
  return result
}

async function requestKuro(phone: string, device: SmsDevice, context: ProviderContext, step: 'send' | 'login', form: Record<string, string>) {
  const path = step === 'send' ? '/user/getSmsCode' : '/user/sdkLogin'
  const stage = step === 'send' ? '短信发送' : '登录'
  let response: Record<string, unknown>
  try {
    response = await readProviderJson(context, `https://api.kurobbs.com${path}`, { method: 'POST',
      body: new URLSearchParams({ mobile: phone, ...form }), headers: {
        Accept: 'application/json', 'Accept-Language': 'zh-CN,zh-Hans;q=0.9', 'User-Agent': 'okhttp/3.11.0',
        source: 'android', osversion: 'Android', model: '2211133C', version: '2.2.0', versioncode: '2200',
        channelid: '1', lang: 'zh-Hans', countrycode: 'CN', token: '', devcode: device.devCode, distinct_id: device.distinctId ?? '',
      } })
  } catch (error) {
    context.signal.throwIfAborted()
    if (error instanceof ProviderError && error.status === 'verification') {
      throw new Error('库街区限制了本次请求，请稍后重试或在官方客户端检查')
    }
    throw new Error(`库街区${stage}请求失败，请稍后重试`)
  }
  const code = typeof response.code === 'number' || typeof response.code === 'string' ? String(response.code) : ''
  if (code !== '200' || response.success === false) {
    const suffix = /^\d{1,8}$/u.test(code) ? `（${code}）` : ''
    throw new Error(`库街区${stage}未完成${suffix}，请检查${step === 'send' ? '人机验证' : '短信验证码'}或稍后重试`)
  }
  return providerObject(response.data)
}

export const kuroSmsProvider: SmsProvider = {
  id: 'kuro', title: '库街区', lifetime: 10 * 60_000, codeLength: [6, 6],
  device: () => ({ devCode: randomBytes(20).toString('hex'), distinctId: randomBytes(16).toString('hex') }),
  captcha: () => captchaId,
  async send(phone, proof, device, _id, context) {
    await requestKuro(phone, device, context, 'send', { geeTestData: JSON.stringify(captchaProof(proof)) })
  },
  async login(phone, code, device, context) {
    const data = await requestKuro(phone, device, context, 'login', { code, devCode: device.devCode, gameList: '' })
    const token = typeof data.token === 'string' ? data.token.trim() : ''
    if (!/^[\x21-\x7e]{1,4096}$/u.test(token) || !data.userId) throw new Error('库街区登录未取得完整凭据')
    return JSON.stringify({ token, devCode: device.devCode, distinctId: device.distinctId })
  },
}
