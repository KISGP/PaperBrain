import { type HttpInstance, type HttpRequestOptions } from '@larksuiteoapi/node-sdk'
import { appFetch } from '@main/infra/proxy'
import { CancelledError } from '@shared/cancelledError'

/**
 * @description 飞书 JSON 接口使用的响应结构。
 */
interface FeishuResponse<T> {
  code?: number
  data?: T
}

/**
 * @description 记录 HTTP 状态和业务错误码，避免将请求凭证传入错误日志。
 */
class FeishuResponseError extends Error {
  /**
   * @description 保存用于生成用户提示的响应状态。
   */
  constructor(readonly status: number, readonly code?: number) {
    super('飞书请求失败。')
  }
}

/**
 * @description 通过应用代理发送飞书 JSON 请求，并限制请求时间和重定向。
 */
async function fetchJson(url: string, init: RequestInit): Promise<FeishuResponse<unknown>> {
  const timeout = AbortSignal.timeout(20_000)
  const response = await appFetch(url, {
    ...init,
    redirect: 'error',
    signal: init.signal
      ? AbortSignal.any([init.signal, timeout])
      : timeout,
  })
  let payload: FeishuResponse<unknown> | null
  try {
    payload = await response.json() as typeof payload
  }
  catch {
    throw new FeishuResponseError(response.status)
  }
  if (!response.ok || payload?.code !== 0)
    throw new FeishuResponseError(response.status, payload?.code)
  return payload
}

/**
 * @description 将 SDK 生成的 JSON 请求交给应用网络会话。
 */
async function sdkFetch<T, R = T, D = unknown>(options: HttpRequestOptions<D>): Promise<R> {
  const url = new URL(options.url ?? '')
  const params = options.params as Record<string, unknown> | undefined
  for (const [key, value] of Object.entries(params ?? {})) {
    for (const item of Array.isArray(value)
      ? value as unknown[]
      : [value]) {
      if (typeof item === 'string' || typeof item === 'number' || typeof item === 'boolean')
        url.searchParams.append(key, String(item))
    }
  }
  const headers = new Headers(options.headers as Record<string, string> | undefined)
  const method = options.method?.toUpperCase() ?? 'GET'
  const body = method === 'GET' || method === 'HEAD' || options.data == null
    ? undefined
    : JSON.stringify(options.data)
  if (body !== undefined)
    headers.set('Content-Type', 'application/json; charset=utf-8')
  return await fetchJson(url.href, { method, headers, body }) as R
}

const sdkTransport: HttpInstance = {
  request: sdkFetch,
  get: (url, options) => sdkFetch({ ...options, url, method: 'GET' }),
  delete: (url, options) => sdkFetch({ ...options, url, method: 'DELETE' }),
  head: (url, options) => sdkFetch({ ...options, url, method: 'HEAD' }),
  options: (url, options) => sdkFetch({ ...options, url, method: 'OPTIONS' }),
  post: (url, data, options) => sdkFetch({
    ...options,
    url,
    data,
    method: 'POST',
  }),
  put: (url, data, options) => sdkFetch({ ...options, url, data, method: 'PUT' }),
  patch: (url, data, options) => sdkFetch({
    ...options,
    url,
    data,
    method: 'PATCH',
  }),
}

/**
 * @description 加载飞书 SDK 并为自建应用构造业务接口客户端。
 */
export async function createApiClient(appId: string, appSecret: string) {
  const sdk = await import('@larksuiteoapi/node-sdk')
  // SDK 日志可能包含请求头，业务层只报告转换后的错误。
  const ignoreLog = () => undefined
  const client = new sdk.Client({
    appId,
    appSecret,
    disableTokenCache: true,
    httpInstance: sdkTransport,
    logger: {
      error: ignoreLog,
      warn: ignoreLog,
      info: ignoreLog,
      debug: ignoreLog,
      trace: ignoreLog,
    },
  })
  return { client, withUserAccessToken: sdk.withUserAccessToken }
}

/**
 * @description 将 SDK 请求或直连请求的错误转换为可操作的提示。
 */
function apiError(operation: string, error: unknown, signal?: AbortSignal): Error {
  if (signal?.aborted)
    return new CancelledError('已取消飞书授权。')
  if (!(error instanceof FeishuResponseError))
    return new Error(`${operation}失败：请检查网络连接后重试。`)
  const { code, status } = error
  if (code === 20002 || code === 20048)
    return new Error('飞书拒绝了应用凭证。请检查 App ID 和 App Secret。')
  if (code === 20049)
    return new Error(`${operation}失败：飞书 PKCE 校验失败，请重新发起授权。`)
  if (code === 20010)
    return new Error('当前飞书账号无法使用此应用。请检查应用的可用范围后重试。')
  if (code === 20037 || code === 20026 || code === 20064 || code === 99991668 || code === 99991669 || code === 99991677 || status === 401)
    return new Error(`${operation}失败：飞书授权已失效，请断开后重新授权（${code ?? status}）。`)
  if (status === 403 || code === 99991672 || code === 99991679)
    return new Error(`${operation}失败：权限不足。请检查自建应用权限和当前账号的文件访问权限（${code ?? status}）。`)
  return new Error(`${operation}失败（飞书错误 ${code ?? status}）。`)
}

/**
 * @description 提取 SDK 业务响应中的数据。
 */
export async function sdkData<T>(operation: string, response: Promise<FeishuResponse<T>>): Promise<T | undefined> {
  try {
    return (await response).data
  }
  catch (error) {
    throw apiError(operation, error)
  }
}

/**
 * @description 请求授权、编辑器鉴权及 SDK 未覆盖的飞书接口。
 */
export async function request<T>(url: string, operation: string, accessToken?: string, body?: object, signal?: AbortSignal, method?: 'PATCH'): Promise<T> {
  const headers = new Headers()
  if (accessToken)
    headers.set('Authorization', `Bearer ${accessToken}`)
  if (body !== undefined)
    headers.set('Content-Type', 'application/json; charset=utf-8')
  try {
    const payload = await fetchJson(url, {
      method: method ?? (body ? 'POST' : 'GET'),
      headers,
      body: body === undefined
        ? undefined
        : JSON.stringify(body),
      signal,
    })
    return (payload.data ?? payload) as T
  }
  catch (error) {
    throw apiError(operation, error, signal)
  }
}
