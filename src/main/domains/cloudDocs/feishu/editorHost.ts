import type { IncomingMessage, ServerResponse } from 'node:http'
import { once } from 'node:events'
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { app } from 'electron'
import log from 'electron-log/main'

const LOOPBACK_HOST = '127.0.0.1'
const EDITOR_PATH = '/feishu-editor.html'
const EDITOR_SCRIPT_PATH = /^\/assets\/feishuEditor-[\w-]+\.js$/
const rendererDir = join(__dirname, '../renderer')
const editorLog = log.scope('feishu')
let localEditorUrl: Promise<string> | undefined

/**
 * @description 仅提供飞书编辑器构建产物，使用请求原始路径匹配白名单。
 */
async function serveEditorFile(request: IncomingMessage, response: ServerResponse, host: string): Promise<void> {
  const path = request.url
  const isHtml = path === EDITOR_PATH
  if (request.headers.host !== host || !path || (!isHtml && !EDITOR_SCRIPT_PATH.test(path))) {
    response.writeHead(404).end()
    return
  }
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    response.writeHead(405, { Allow: 'GET, HEAD' }).end()
    return
  }

  try {
    const file = await readFile(join(rendererDir, path.slice(1)))
    response.writeHead(200, {
      'Cache-Control': 'no-store',
      'Content-Length': file.length,
      'Content-Type': isHtml
        ? 'text/html; charset=utf-8'
        : 'text/javascript; charset=utf-8',
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
    }).end(request.method === 'HEAD'
      ? undefined
      : file)
  }
  catch (error) {
    editorLog.error('读取飞书编辑器构建产物失败', error)
    response.writeHead(500).end()
  }
}

/**
 * @description 在系统分配的回环端口上启动编辑器服务，并在应用退出时关闭连接。
 */
async function startLocalEditorHost(): Promise<string> {
  const shutdown = new AbortController()
  let host = ''
  const server = createServer((request, response) => {
    void serveEditorFile(request, response, host)
  })

  function stop(): void {
    shutdown.abort()
    server.closeAllConnections()
  }

  app.once('will-quit', stop)
  try {
    server.listen({ host: LOOPBACK_HOST, port: 0, signal: shutdown.signal })
    await once(server, 'listening', { signal: shutdown.signal })
    const address = server.address()
    if (!address || typeof address === 'string')
      throw new Error('无法取得飞书编辑器监听端口。')
    host = `${LOOPBACK_HOST}:${address.port}`
    server.on('error', error => editorLog.error('飞书编辑器本机服务发生错误', error))
    return `http://${host}${EDITOR_PATH}`
  }
  catch (error) {
    app.removeListener('will-quit', stop)
    stop()
    editorLog.error('启动飞书编辑器本机服务失败', error)
    throw new Error('无法启动飞书编辑器的本机页面，请重试。', { cause: error })
  }
}

/**
 * @description 获取开发服务器或本机编辑器服务提供的飞书鉴权宿主地址。
 * @remarks 并发请求共用同一次监听，启动失败后可重试。
 */
export async function getFeishuEditorUrl(): Promise<string> {
  const devServer = !app.isPackaged && process.env.ELECTRON_RENDERER_URL
  if (devServer) {
    const base = devServer.endsWith('/')
      ? devServer
      : `${devServer}/`
    const url = new URL(EDITOR_PATH.slice(1), base)
    if (url.protocol !== 'http:' && url.protocol !== 'https:')
      throw new Error('飞书编辑器需要 HTTP 或 HTTPS 页面。')
    return url.href
  }

  localEditorUrl ??= startLocalEditorHost().catch((error: unknown) => {
    localEditorUrl = undefined
    throw error
  })
  return localEditorUrl
}
