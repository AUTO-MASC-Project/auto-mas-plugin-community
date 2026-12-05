type SmsVerificationState = 'ready' | 'verified' | 'closed' | 'error'
type SmsProof = Record<string, unknown>
interface SmsCaptcha {
  destroy?(): void
  onReady(callback: () => void): void
  showCaptcha(): void
  onSuccess(callback: () => void): void
  getValidate(): SmsProof | false
  onError(callback: () => void): void
  onClose?(callback: () => void): void
}
interface SmsCaptchaOptions {
  captchaId: string
  product: string
  https?: boolean
  clientType?: string
  language?: string
  protocol?: string
}
type InitSmsCaptcha = (options: SmsCaptchaOptions, ready: (captcha: SmsCaptcha) => void) => void

{
  const params = new URLSearchParams(location.hash.slice(1))
  const nonce = params.get('nonce')
  const captchaId = params.get('captchaId')
  const statusText = document.getElementById('status')!
  const jiaojiaojiao = location.pathname === '/jiaojiaojiao-verification.html'
  const channel = jiaojiaojiao ? 'jiaojiaojiao' : 'kuro'

  if (window.parent !== window && /^[a-f0-9]{32}$/u.test(nonce ?? '') && captchaId && /^[\w-]{8,128}$/u.test(captchaId)) {
    const send = (state: SmsVerificationState, proof?: SmsProof) => window.parent.postMessage({ type: `mas-${channel}-verification`, nonce, state, proof }, location.origin)
    let captcha: SmsCaptcha | undefined
    let finished = false
    const finish = (state: SmsVerificationState, proof?: SmsProof) => {
      if (finished) return
      finished = true
      clearTimeout(timeout)
      send(state, proof)
    }
    const timeout = setTimeout(() => finish('error'), 20000)
    const sdk = document.createElement('script')
    sdk.src = jiaojiaojiao ? 'https://dnabbs.yingxiong.com/lib/ct4.js' : 'https://static.geetest.com/v4/gt4.js'
    sdk.onerror = () => finish('error')
    sdk.onload = () => {
      try {
        const sdkWindow = window as typeof window & { initAlicom4: InitSmsCaptcha; initGeetest4: InitSmsCaptcha }
        const init = jiaojiaojiao ? sdkWindow.initAlicom4 : sdkWindow.initGeetest4
        const config = jiaojiaojiao ? { captchaId, product: 'bind', https: true, clientType: 'android' }
          : { captchaId, product: 'bind', language: 'zho', protocol: 'https://' }
        init(config, instance => {
          captcha = instance
          if (finished) return instance.destroy?.()
          instance.onReady(() => {
            if (finished) return
            clearTimeout(timeout)
            statusText.textContent = '请完成验证。'
            send('ready')
            instance.showCaptcha()
          })
          instance.onSuccess(() => {
            const result = instance.getValidate()
            if (!result) return finish('error')
            if (jiaojiaojiao) return finish('verified', result)
            const { lot_number, pass_token, gen_time, captcha_output } = result
            finish('verified', { captcha_id: captchaId, lot_number, pass_token, gen_time, captcha_output })
          })
          instance.onError(() => finish('error'))
          instance.onClose?.(() => finish('closed'))
        })
      } catch { finish('error') }
    }
    window.addEventListener('pagehide', () => {
      clearTimeout(timeout)
      captcha?.destroy?.()
    }, { once: true })
    document.head.append(sdk)
  }
}
