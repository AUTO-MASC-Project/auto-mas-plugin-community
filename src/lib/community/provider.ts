export type CommunityStatus = 'success' | 'already' | 'failed' | 'verification'
export const signLabels: Record<CommunityStatus, string> = { success: '成功', already: '已签到', failed: '失败', verification: '需要验证' }
export type CommunitySignResult = { status: CommunityStatus; message: string; gainSeconds?: number }
export type CommunityMetric = { label: string; value: string }
export type CommunityTarget = { credential: string; roleUid?: string; server?: string; attendanceGameId?: string }
export type DiscoveredCommunityRole = { profileId: string; roleUid: string; server: string; name: string; attendanceGameId?: string }
export type ServerOption = { label: string; value: string }
export type ProviderContext = { request: typeof fetch; signal: AbortSignal; now: Date; pause?: (signal: AbortSignal) => Promise<void> }

export type CommunityProvider = {
  id: string
  title: string
  platform: string
  credentialHint: string
  roleRequired?: boolean
  serverRequired?: boolean
  serverHint?: string
  serverOptions?: readonly ServerOption[]
  supportsSign?: boolean
  validateCredential(input: string): string
  refreshCredential?(input: string, context: ProviderContext): Promise<string>
  validateRole?(target: Pick<CommunityTarget, 'roleUid' | 'server'>): void
  sign(target: CommunityTarget, context: ProviderContext): Promise<CommunitySignResult>
  activity?(target: CommunityTarget, context: ProviderContext): Promise<CommunityMetric[]>
}

export class ProviderError extends Error {
  readonly status: 'failed' | 'verification' | 'unavailable'

  constructor(message: string, status: ProviderError['status'] = 'failed') {
    super(message)
    this.status = status
  }
}

export function providerObject(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

export async function readProviderJsonWithHeaders(context: ProviderContext, url: string | URL, init: RequestInit = {},
  limit = 2 * 1024 * 1024, decode: (source: string) => unknown = JSON.parse) {
  let response: Response
  try {
    response = await context.request(url, { ...init, redirect: 'error', signal: AbortSignal.any([context.signal, AbortSignal.timeout(15000)]) })
  } catch {
    context.signal.throwIfAborted()
    throw new ProviderError('社区接口请求失败或超时')
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined)
    if (response.status === 401) throw new ProviderError('社区凭据已失效，请重新配置', 'unavailable')
    if (response.status === 403 || response.status === 429) throw new ProviderError('社区接口要求验证或限制访问，请在官方客户端检查', 'verification')
    throw new ProviderError(`社区接口返回 HTTP ${response.status}`)
  }
  const reader = response.body?.getReader()
  if (!reader) throw new ProviderError('社区接口返回空数据')
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > limit) {
        await reader.cancel().catch(() => undefined)
        throw new ProviderError('社区接口响应过大')
      }
      chunks.push(value)
    }
    const source = decode(Buffer.concat(chunks, size).toString('utf8'))
    if (!source || Array.isArray(source) || typeof source !== 'object') throw new Error()
    return { payload: providerObject(source), headers: response.headers }
  } catch (error) {
    context.signal.throwIfAborted()
    if (error instanceof ProviderError) throw error
    throw new ProviderError('社区接口响应格式无效或读取超时')
  } finally { reader.releaseLock() }
}

export async function readProviderJson(context: ProviderContext, url: string | URL, init: RequestInit = {}, limit?: number, decode?: (source: string) => unknown) {
  return (await readProviderJsonWithHeaders(context, url, init, limit, decode)).payload
}
