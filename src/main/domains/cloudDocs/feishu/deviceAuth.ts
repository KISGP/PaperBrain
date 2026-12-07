import { setTimeout } from 'node:timers/promises'
import { request } from '@main/domains/cloudDocs/feishu/api'
import { appFetch } from '@main/infra/proxy'
import { CancelledError } from '@shared/cancelledError'
import { FEISHU_SCOPES } from '@shared/cloudDocs/feishu'
import log from 'electron-log/main'

/**
 * @description 两种用户授权方式共用的令牌响应字段。
 */
export interface OAuthTokenResponse {
  access_token?: string
  refresh_token?: string
  expires_in?: number
  refresh_token_expires_in?: number
  refresh_expires_in?: number
  scope?: string
}

/**
 * @description 设备授权端点返回的确认链接和轮询参数。
 */
interface DeviceResponse extends OAuthTokenResponse {
  error?: string
  code?: number
  error_description?: string
  device_code?: string
  user_code?: string
  verification_uri?: string
  verification_uri_complete?: string
  interval?: number
}

const ACCOUNTS = 'https://accounts.feishu.cn'
const OPEN_API = 'https://open.feishu.cn/open-apis'

/**
 * @description 查询当前应用缺少的用户权限，供设备授权失败时诊断。
 * @remarks 只在进程内临时使用应用身份查询自身配置，业务调用仍使用用户令牌。
 */
async function missingUserScopes(appId: string, appSecret: string, signal: AbortSignal): Promise<string[] | undefined> {
  try {
    const token = await request<{ tenant_access_token?: string }>(
      `${OPEN_API}/auth/v3/tenant_access_token/internal`,
      '获取飞书应用诊断令牌',
      undefined,
      { app_id: appId, app_secret: appSecret },
      signal,
    )
    if (!token.tenant_access_token)
      throw new Error('飞书没有返回应用诊断令牌。')
    const { scopes } = await request<{
      scopes?: { scope_name: string, grant_status: number, scope_type?: 'user' | 'tenant' }[]
    }>(`${OPEN_API}/application/v6/scopes`, '查询飞书应用权限', token.tenant_access_token, undefined, signal)
    if (!scopes)
      return undefined
    const userScopes = scopes.filter(scope => scope.scope_type !== 'tenant')
    return FEISHU_SCOPES.filter((name) => {
      const matching = userScopes.filter(scope => scope.scope_name === name)
      // 续期依赖 OAuth 保留权限，应用权限列表可能省略它。
      if (name === 'offline_access' && !matching.length)
        return false
      return !matching.some(scope => scope.grant_status === 1)
    })
  }
  catch (error) {
    signal.throwIfAborted()
    log.scope('feishu').warn('无法查询飞书应用权限', error instanceof Error
      ? error.message
      : '未知错误')
    return undefined
  }
}

/**
 * @description 将飞书授权错误转换为提示，只附带错误类型、状态和数字错误码。
 */
function deviceError(operation: string, status: number, data?: DeviceResponse): Error {
  let hint: string | undefined
  if (data?.error === 'invalid_client' || /missing a required parameter:\s*client_secret/i.test(data?.error_description ?? ''))
    hint = '飞书未接受本机保存的应用凭证，请核对该应用的 App ID 和 App Secret'
  else if (data?.error === 'invalid_scope')
    hint = '飞书未接受请求的用户权限，请检查应用已发布的用户身份权限'
  else if (data?.error === 'unauthorized_client' || data?.error === 'unsupported_grant_type')
    hint = '飞书未允许该应用使用设备授权，可尝试使用已保存的应用改用浏览器授权'
  else if (data?.error === 'access_denied')
    hint = '飞书拒绝了授权请求，请查看应用的可用范围和组织策略'
  const details = [`HTTP ${status}`]
  if (typeof data?.error === 'string' && /^[a-z][a-z_]{0,39}$/.test(data.error))
    details.push(data.error)
  if (typeof data?.code === 'number' && Number.isSafeInteger(data.code) && data.code !== 0)
    details.push(`飞书错误 ${data.code}`)
  return new Error(`${operation}失败${hint
    ? `：${hint}`
    : ''}（${details.join('，')}）。`)
}

/**
 * @description 发送设备授权表单，保留 OAuth 错误以区分等待、拒绝和超时。
 */
async function postOAuth(path: string, operation: string, params: Record<string, string>, signal?: AbortSignal, auth?: string) {
  const timeout = AbortSignal.timeout(20_000)
  let response: Response
  try {
    response = await appFetch(`${ACCOUNTS}${path}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        ...(auth
          ? { Authorization: auth }
          : {}),
      },
      body: new URLSearchParams(params).toString(),
      redirect: 'error',
      signal: signal
        ? AbortSignal.any([signal, timeout])
        : timeout,
    })
  }
  catch {
    if (signal?.aborted)
      throw new CancelledError('已取消飞书连接。')
    throw new Error(`${operation}失败，请检查网络后重试。`)
  }
  let data: DeviceResponse | null
  try {
    data = await response.json() as DeviceResponse | null
  }
  catch {
    throw deviceError(operation, response.status)
  }
  if (!data || typeof data !== 'object' || (!response.ok && !data.error && !data.code))
    throw deviceError(operation, response.status, data ?? undefined)
  return { data, status: response.status }
}

/**
 * @description 获取并轮询飞书设备授权，不要求自建应用登记回调地址。
 */
export async function authorizeDevice(appId: string, appSecret: string, signal: AbortSignal, onLink: (url: string, expiresAt: number, userCode?: string) => void): Promise<OAuthTokenResponse> {
  const { data: begin, status } = await postOAuth('/oauth/v1/device_authorization', '申请飞书授权码', {
    client_id: appId,
    scope: FEISHU_SCOPES.join(' '),
  }, signal, `Basic ${Buffer.from(`${appId}:${appSecret}`).toString('base64')}`)
  const url = begin.verification_uri_complete || begin.verification_uri
  if (begin.error === 'invalid_scope' || begin.code === 20043) {
    const missing = await missingUserScopes(appId, appSecret, signal)
    if (missing?.length)
      throw new Error(`飞书拒绝了应用 ${appId} 的授权范围（20043）。飞书未返回以下权限为已开通的用户身份权限：${missing.join('、')}。`)
    const described = typeof begin.error_description === 'string'
      ? (begin.error_description.match(/[\w.:-]+/g) ?? []).map(name => name.replace(/\.+$/, ''))
      : []
    const mentioned = FEISHU_SCOPES.filter(scope => described.includes(scope))
    if (mentioned.length)
      throw new Error(`飞书拒绝了应用 ${appId} 的授权范围（20043）。飞书错误说明提及：${mentioned.join('、')}。`)
    throw new Error(`飞书拒绝了应用 ${appId} 请求的权限范围（20043）。请在该应用的权限管理中核对：${FEISHU_SCOPES.join('、')}。`)
  }
  if (begin.error || (begin.code && begin.code !== 0))
    throw deviceError('申请飞书授权码', status, begin)
  if (typeof begin.device_code !== 'string' || !begin.device_code || typeof url !== 'string' || !url)
    throw new Error(`飞书未返回设备授权码或确认链接（HTTP ${status}）。`)
  const duration = begin.expires_in && begin.expires_in > 0
    ? Math.min(begin.expires_in, 600)
    : 240
  const timeout = AbortSignal.timeout(duration * 1000)
  const polling = AbortSignal.any([signal, timeout])
  let interval = begin.interval && begin.interval > 0
    ? Math.min(begin.interval, 60)
    : 5
  onLink(url, Date.now() + duration * 1000, begin.verification_uri_complete ? undefined : begin.user_code)
  try {
    while (!polling.aborted) {
      await setTimeout(interval * 1000, undefined, { signal: polling })
      const { data: result, status } = await postOAuth('/oauth/v3/token', '获取飞书用户令牌', {
        grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
        device_code: begin.device_code,
        client_id: appId,
        client_secret: appSecret,
      }, polling)
      if (result.access_token && !result.error && !result.code)
        return result
      if (result.error === 'authorization_pending')
        continue
      if (result.error === 'slow_down') {
        interval = Math.min(interval + 5, 60)
        continue
      }
      if (result.error === 'access_denied')
        throw new CancelledError('你已取消飞书用户授权。')
      if (result.error === 'expired_token' || result.error === 'invalid_grant')
        break
      throw deviceError('获取飞书用户令牌', status, result)
    }
  }
  catch (error) {
    if (!timeout.aborted || signal.aborted)
      throw error
  }
  throw new Error('飞书用户授权链接已过期，请重试。')
}

/**
 * @description 使用设备授权的令牌端点刷新用户令牌。
 */
export async function refreshDeviceToken(appId: string, appSecret: string, refreshToken: string): Promise<OAuthTokenResponse> {
  const { data: result, status } = await postOAuth('/oauth/v3/token', '刷新飞书用户令牌', {
    grant_type: 'refresh_token',
    refresh_token: refreshToken,
    client_id: appId,
    client_secret: appSecret,
  })
  if (result.error === 'invalid_grant' || result.error === 'expired_token')
    throw new Error('飞书授权已过期，请断开后重新授权。')
  if (result.error || (result.code && result.code !== 0))
    throw deviceError('刷新飞书用户令牌', status, result)
  return result
}
