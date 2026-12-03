import { FEISHU_REDIRECT_URI, FEISHU_SCOPES } from '@shared/cloudDocs/feishu'
import { authorizeViaLoopback } from '../../../infra/oauthLoopback'

/**
 * @description 通过已登记的回调地址取得飞书授权码。
 */
export function authorize(appId: string, signal: AbortSignal): Promise<{ code: string, verifier: string, redirectUri: string }> {
  return authorizeViaLoopback({
    label: '飞书',
    signal,
    redirectUri: FEISHU_REDIRECT_URI,
    validateCode: code => /^[\w-]{1,1024}$/.test(code),
    timeoutMessage: '等待飞书授权超时。请检查应用可用范围、回调地址和浏览器提示后重试。',
    buildAuthorizeUrl: (redirectUri) => {
      const url = new URL('https://accounts.feishu.cn/open-apis/authen/v1/authorize')
      url.search = new URLSearchParams({
        client_id: appId,
        response_type: 'code',
        redirect_uri: redirectUri,
        scope: FEISHU_SCOPES.join(' '),
        prompt: 'consent',
      }).toString()
      return url
    },
  })
}
