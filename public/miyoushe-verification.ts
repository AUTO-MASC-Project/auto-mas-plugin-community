interface MiyousheCaptchaProof {
  geetest_challenge: string
  geetest_validate: string
  geetest_seccode: string
}
interface MiyousheCaptcha {
  destroy?(): void
  onReady(callback: () => void): void
  onSuccess(callback: () => void): void
  getValidate(): MiyousheCaptchaProof | false
  onError(callback: () => void): void
  appendTo(selector: string): void
}
interface MiyousheCaptchaOptions {
  gt: string
  challenge: string
  new_captcha: boolean
  offline: boolean
  product: string
  lang: string
  https: boolean
  width: string
}
type InitMiyousheCaptcha = (options: MiyousheCaptchaOptions, ready: (captcha: MiyousheCaptcha) => void) => void

{
  const params = new URLSearchParams(location.hash.slice(1))
  const gt = params.get('gt')
  const challenge = params.get('challenge')
  const nonce = params.get('nonce')
  const status = document.getElementById('status')!

  if (window.parent !== window && gt && challenge && /^[0-9a-f]{32}$/i.test(gt) && /^[\w-]{24,128}$/.test(challenge)
    && /^[a-f0-9]{32}$/.test(nonce ?? '')) {
    let captcha: MiyousheCaptcha | undefined
    let finished = false
    const finish = (state: 'verified' | 'error', proof?: MiyousheCaptchaProof) => {
      if (finished) return
      finished = true
      clearTimeout(timer)
      window.parent.postMessage({ type: 'mas-miyoushe-verification', nonce, state, proof }, location.origin)
    }
    const timer = setTimeout(() => finish('error'), 25000)
    const sdk = document.createElement('script')
    sdk.src = 'https://static.geetest.com/static/tools/gt.js'
    sdk.onerror = () => finish('error')
    sdk.onload = () => {
      try {
        const sdkWindow = window as typeof window & { initGeetest: InitMiyousheCaptcha }
        sdkWindow.initGeetest({ gt, challenge, new_captcha: true, offline: false, product: 'embed', lang: 'zh-cn', https: true, width: '100%' }, instance => {
          captcha = instance
          if (finished) return instance.destroy?.()
          instance.onReady(() => {
            clearTimeout(timer)
            status.textContent = '请完成下方验证。'
          })
          instance.onSuccess(() => {
            const proof = instance.getValidate()
            if (!proof) return finish('error')
            const { geetest_challenge, geetest_validate, geetest_seccode } = proof
            finish('verified', { geetest_challenge, geetest_validate, geetest_seccode })
          })
          instance.onError(() => finish('error'))
          instance.appendTo('#captcha')
        })
      } catch { finish('error') }
    }
    window.addEventListener('pagehide', () => {
      clearTimeout(timer)
      captcha?.destroy?.()
    }, { once: true })
    document.head.append(sdk)
  }
}
