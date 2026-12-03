import { CancelledError } from '@shared/cancelledError'
import { FEISHU_SCOPES } from '@shared/cloudDocs/feishu'
import { appFetch } from '../../../infra/proxy'

/**
 * @description 使用官方 SDK 绑定已有应用或创建应用，并在主进程接收凭证。
 */
export async function registerApplication(signal: AbortSignal, onLink: (url: string, expireIn: number) => void) {
  const { registerApp, defaultHttpInstance } = await import('@larksuiteoapi/node-sdk')
  signal.throwIfAborted()
  const interceptor = defaultHttpInstance.interceptors.request.use((config) => {
    config.adapter = async (request) => {
      const response = await appFetch(request.url ?? '', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: typeof request.data === 'string'
          ? request.data
          : undefined,
        redirect: 'error',
        signal: AbortSignal.any([
          signal,
          AbortSignal.timeout(20_000),
        ]),
      })
      return {
        data: await response.json(),
        status: response.status,
        statusText: response.statusText,
        headers: {},
        config: request,
      }
    }
    return config
  }, undefined, {
    synchronous: true,
    // node-sdk@1.77.0 的注册发起与轮询共用此路径，Lark 租户切换时使用第二个主机。
    runWhen: config => config.url === 'https://accounts.feishu.cn/oauth/v1/app/registration'
      || config.url === 'https://accounts.larksuite.com/oauth/v1/app/registration',
  })
  let result: Awaited<ReturnType<typeof registerApp>>
  try {
    result = await registerApp({
      source: 'paperbrain',
      signal,
      appPreset: {
        name: 'PaperBrain',
        desc: '在 PaperBrain 中使用飞书云文档',
      },
      addons: {
        preset: false,
        scopes: {
          user: [...FEISHU_SCOPES],
        },
      },
      onQRCodeReady: ({ url, expireIn }) => onLink(url, expireIn),
    })
  }
  catch (error) {
    const code = error && typeof error === 'object' && 'code' in error
      ? error.code
      : undefined
    if (signal.aborted || code === 'abort')
      throw new CancelledError('已取消飞书连接。')
    if (code === 'access_denied')
      throw new CancelledError('已取消绑定飞书应用。')
    if (code === 'expired_token')
      throw new Error('飞书应用确认链接已过期，请重试。')
    // SDK 的网络错误可能包含设备码，请不要透传原始错误。
    throw new Error('无法绑定飞书应用。请检查网络或查看飞书确认页后重试。')
  }
  finally {
    defaultHttpInstance.interceptors.request.eject(interceptor)
  }
  if (result.user_info?.tenant_brand === 'lark')
    throw new Error('请使用飞书账号绑定应用。')
  if (!/^cli_[a-z\d]+$/i.test(result.client_id) || typeof result.client_secret !== 'string' || !result.client_secret)
    throw new Error('飞书没有返回有效的应用凭证。')
  return { appId: result.client_id, appSecret: result.client_secret }
}
