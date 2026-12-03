import { authorizeViaLoopback } from '../../../infra/oauthLoopback'

/**
 * @description 允许应用创建及访问其使用的 Drive 文件的授权范围。
 */
export const DRIVE_FILE_SCOPE = 'https://www.googleapis.com/auth/drive.file'

/**
 * @description 通过系统浏览器和动态本机端口取得 Google 授权码。
 */
export function authorize(clientId: string, signal: AbortSignal): Promise<{ code: string, verifier: string, redirectUri: string }> {
  return authorizeViaLoopback({
    label: 'Google',
    signal,
    validateCode: code => code.length <= 4096 && !/[\s\u0000-\u001F]/.test(code),
    invalidResponseMessage: 'Google 没有完成授权，请重试。',
    buildAuthorizeUrl: (redirectUri) => {
      const url = new URL('https://accounts.google.com/o/oauth2/v2/auth')
      url.search = new URLSearchParams({
        client_id: clientId,
        redirect_uri: redirectUri,
        response_type: 'code',
        scope: `https://www.googleapis.com/auth/drive.metadata.readonly ${DRIVE_FILE_SCOPE}`,
        access_type: 'offline',
        prompt: 'consent select_account',
      }).toString()
      return url
    },
  })
}
