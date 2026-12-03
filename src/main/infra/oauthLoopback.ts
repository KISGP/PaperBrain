import { createHash, randomBytes } from 'node:crypto'
import { createServer } from 'node:http'
import { CancelledError } from '@shared/cancelledError'
import { shell } from 'electron'

/**
 * @description 供应商的本机回调和授权页配置。
 */
interface LoopbackOptions {
  label: string
  signal: AbortSignal
  redirectUri?: string
  buildAuthorizeUrl: (redirectUri: string) => URL
  validateCode: (code: string) => boolean
  invalidResponseMessage?: string
  timeoutMessage?: string
}

/**
 * @description 通过 IPv4 本机回调完成浏览器 PKCE 授权。
 * @remarks 仅接受匹配主机、来源、路径和 state 的 GET 回调。
 */
export async function authorizeViaLoopback(options: LoopbackOptions): Promise<{ code: string, verifier: string, redirectUri: string }> {
  const { label, signal } = options
  let redirectUri = options.redirectUri ?? ''
  let callback = redirectUri
    ? new URL(redirectUri)
    : undefined
  const port = callback
    ? Number(callback.port)
    : 0
  if (callback && (callback.origin !== `http://127.0.0.1:${port}` || callback.username || callback.password || callback.search || callback.hash))
    throw new Error(`${label}授权回调地址无效。`)
  const state = randomBytes(32).toString('base64url')
  const verifier = randomBytes(32).toString('base64url')
  const challenge = createHash('sha256').update(verifier).digest('base64url')

  return new Promise((resolve, reject) => {
    let finished = false
    const server = createServer((req, res) => {
      const incoming = callback && URL.parse(req.url ?? '/', callback.origin)
      if (finished || !callback || !incoming || req.method !== 'GET' || req.headers.host !== callback.host
        || incoming.origin !== callback.origin || incoming.pathname !== callback.pathname) {
        res.writeHead(404).end()
        return
      }
      res.setHeader('Content-Type', 'text/plain; charset=utf-8')
      res.setHeader('Cache-Control', 'no-store')
      res.setHeader('Referrer-Policy', 'no-referrer')
      res.setHeader('Connection', 'close')
      if (incoming.searchParams.get('state') !== state) {
        res.writeHead(400).end(`${label}授权回调校验失败。请返回 PaperBrain 取消后重试。`)
        return
      }
      const code = incoming.searchParams.get('code')
      const invalidCode = `${label}没有返回有效的授权码，请重试。`
      if (incoming.searchParams.get('error') === 'access_denied') {
        const error = new CancelledError(`你已取消${label}授权。`)
        res.writeHead(400).end(error.message)
        finish(error)
        return
      }
      if (incoming.searchParams.has('error') || !code || !options.validateCode(code)) {
        const message = incoming.searchParams.has('error')
          ? options.invalidResponseMessage ?? invalidCode
          : invalidCode
        res.writeHead(400).end(message)
        finish(new Error(message))
        return
      }
      res.end(`PaperBrain 已收到${label}授权结果。请返回应用查看连接状态。`)
      finish({ code, verifier, redirectUri })
    })
    const timer = setTimeout(() => finish(new Error(options.timeoutMessage ?? `等待${label}授权超时，请重试。`)), 5 * 60_000)

    function cancel(): void {
      finish(new CancelledError(`已取消${label}授权。`))
    }

    function finish(result: Error | { code: string, verifier: string, redirectUri: string }): void {
      if (finished)
        return
      finished = true
      clearTimeout(timer)
      signal.removeEventListener('abort', cancel)
      if (server.listening) {
        server.close()
        server.closeIdleConnections()
      }
      if (result instanceof Error)
        reject(result)
      else
        resolve(result)
    }

    if (signal.aborted) {
      cancel()
      return
    }
    signal.addEventListener('abort', cancel, { once: true })
    server.on('error', (error: NodeJS.ErrnoException) => {
      if (port && error.code === 'EADDRINUSE')
        finish(new Error(`${label}授权回调端口 ${port} 正被占用。请关闭占用程序后重试。`))
      else if (port && error.code === 'EACCES')
        finish(new Error(`系统拒绝监听${label}授权回调端口 ${port}。`))
      else
        finish(new Error(`无法启动本机${label}授权回调，请重试。`, { cause: error }))
    })
    server.listen(port, '127.0.0.1', () => {
      if (finished) {
        server.close()
        server.closeIdleConnections()
        return
      }
      const address = server.address()
      if (!address || typeof address === 'string') {
        finish(new Error(`无法读取本机${label}授权回调地址。`))
        return
      }
      if (!callback) {
        redirectUri = `http://127.0.0.1:${address.port}`
        callback = new URL(redirectUri)
      }
      try {
        const url = options.buildAuthorizeUrl(redirectUri)
        url.searchParams.set('state', state)
        url.searchParams.set('code_challenge', challenge)
        url.searchParams.set('code_challenge_method', 'S256')
        void shell.openExternal(url.href).catch((error: unknown) => finish(new Error(`无法打开${label}授权页面。`, { cause: error })))
      }
      catch (error) {
        finish(new Error(`无法打开${label}授权页面。`, { cause: error }))
      }
    })
  })
}
