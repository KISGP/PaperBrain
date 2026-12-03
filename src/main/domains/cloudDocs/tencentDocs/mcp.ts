import type { Core } from '../../../infra/core'
import { app } from 'electron'
import log from 'electron-log/main'
import { appFetch } from '../../../infra/proxy'
import { isRecord } from '../../../infra/records'

const ENDPOINT = 'https://docs.qq.com/openapi/mcp'
const PROTOCOL_VERSION = '2025-06-18'
const SESSION_HEADER = 'Mcp-Session-Id'
const IDLE_TIMEOUT = 5 * 60_000

/**
 * @description 腾讯文档 MCP 工具名。
 */
export type McpTool = 'manage.folder_list' | 'manage.create_file' | 'manage.query_file_info' | 'smartcanvas.edit'

/**
 * @description 一次 MCP 握手建立的请求上下文。
 */
interface Transport {
  headers: Headers
  sequence: number
}

/**
 * @description 绑定设备库与个人令牌的会话状态。
 */
interface Connection {
  token: string
  controller: AbortController
  active: number
  idle?: ReturnType<typeof setTimeout>
  pending?: Promise<Transport>
  transport?: Transport
}

/**
 * @description 服务端拒绝已失效的会话标识。
 */
class SessionExpiredError extends Error {}

const connections = new Map<Core, Connection>()

/**
 * @description 读取指定请求的 JSON 或事件流响应。
 */
async function readResponse(response: Response, id: number): Promise<unknown> {
  if (!response.headers.get('content-type')?.startsWith('text/event-stream'))
    return response.json()
  if (!response.body)
    throw new Error('腾讯文档返回了空响应。')

  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
  let pending = ''
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done)
        throw new Error('腾讯文档没有返回操作结果。')
      pending += value
      if (pending.length > 4_000_000)
        throw new Error('腾讯文档响应过大。')
      let boundary = /\r?\n\r?\n/.exec(pending)
      while (boundary) {
        const data = pending.slice(0, boundary.index).split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => line.slice(5).replace(/^ /, '')).join('\n')
        pending = pending.slice(boundary.index + boundary[0].length)
        if (data) {
          const message: unknown = JSON.parse(data)
          if (isRecord(message) && message.id === id)
            return message
        }
        boundary = /\r?\n\r?\n/.exec(pending)
      }
    }
  }
  finally {
    void reader.cancel().catch(() => log.scope('tencent-docs').debug('腾讯文档事件流已结束。'))
  }
}

/**
 * @description 将服务端状态映射为无需暴露远端正文或凭证的提示。
 */
function remoteError(status: number | string, detail = ''): Error {
  if (status === 401 || Number(status) === 400006 || /\b400006\b/.test(detail))
    return new Error('腾讯文档授权无效或已失效，请断开后重新授权。')
  if (Number(status) === 400007 || /\b400007\b/.test(detail))
    return new Error('腾讯文档提示此操作需要 VIP 权限。')
  if (status === 403)
    return new Error('腾讯文档拒绝了此操作，请检查账号和文档权限。')
  if (status === 429)
    return new Error('腾讯文档请求过于频繁，请稍后重试。')
  return new Error('腾讯文档未能完成操作，请检查文档权限或稍后重试。')
}

/**
 * @description 解包腾讯文档工具结果并校验业务错误。
 */
function readToolResult(result: Record<string, unknown>): Record<string, unknown> {
  let value: unknown = result.structuredContent
  const blocks: unknown[] = Array.isArray(result.content)
    ? result.content
    : []
  const block = blocks.find(item => isRecord(item) && item.type === 'text' && typeof item.text === 'string')
  const body = isRecord(block) && typeof block.text === 'string'
    ? block.text
    : ''
  if (result.isError)
    throw remoteError(0, body)
  if (value === undefined && body) {
    try {
      value = JSON.parse(body) as unknown
    }
    catch {
      throw remoteError(0, body)
    }
  }
  if (!isRecord(value))
    throw new Error('腾讯文档返回了无效的工具结果。')
  const error = value.error
  if (error || (value.ret !== undefined && value.ret !== 0 && value.ret !== '0')) {
    const code = isRecord(error)
      ? error.code
      : value.ret
    throw remoteError(typeof code === 'number' || typeof code === 'string'
      ? code
      : 0, JSON.stringify(error ?? ''))
  }
  return value
}

/**
 * @description 向腾讯文档发送固定端点的协议消息。
 */
async function post(
  transport: Transport,
  signal: AbortSignal,
  method: string,
  params?: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const { headers } = transport
  const id = method === 'notifications/initialized'
    ? undefined
    : ++transport.sequence
  signal.throwIfAborted()
  let response: Response
  try {
    response = await appFetch(ENDPOINT, {
      method: 'POST',
      headers,
      body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
      redirect: 'error',
      signal: AbortSignal.any([
        signal,
        AbortSignal.timeout(20_000),
      ]),
    })
  }
  catch (error) {
    signal.throwIfAborted()
    throw new Error('无法连接腾讯文档，请检查网络后重试。', { cause: error })
  }
  if (!response.ok) {
    if (method === 'tools/call' && response.status === 404 && headers.has(SESSION_HEADER)) {
      void response.body?.cancel().catch(() => log.scope('tencent-docs').debug('腾讯文档失效会话的响应已结束。'))
      signal.throwIfAborted()
      throw new SessionExpiredError('腾讯文档会话已失效，请刷新后重试。')
    }
    const detail = await response.text().catch(() => '')
    signal.throwIfAborted()
    throw remoteError(response.status, detail)
  }
  if (method === 'initialize') {
    const sessionId = response.headers.get(SESSION_HEADER)
    if (sessionId)
      headers.set(SESSION_HEADER, sessionId)
  }
  if (id === undefined) {
    await response.body?.cancel()
    return {}
  }
  const value = await readResponse(response, id).catch((error: unknown) => {
    signal.throwIfAborted()
    log.scope('tencent-docs').warn('腾讯文档响应无法读取。', error instanceof Error
      ? error.name
      : '未知错误')
    throw new Error('未收到腾讯文档的操作结果。写入操作请先刷新确认。')
  })
  signal.throwIfAborted()
  if (!isRecord(value) || value.id !== id || !isRecord(value.result)) {
    const error = isRecord(value) && isRecord(value.error)
      ? value.error
      : undefined
    throw remoteError(0, typeof error?.message === 'string'
      ? error.message
      : '')
  }
  return value.result
}

/**
 * @description 尽力关闭服务端分配的会话。
 */
function releaseTransport({ headers }: Transport): void {
  if (!headers.has(SESSION_HEADER))
    return
  void appFetch(ENDPOINT, {
    method: 'DELETE',
    headers,
    redirect: 'error',
    signal: AbortSignal.timeout(5_000),
  }).then(response => response.body?.cancel()).catch(() => log.scope('tencent-docs').debug('腾讯文档会话关闭请求未完成。'))
}

/**
 * @description 协商协议版本并完成初始化通知。
 */
async function initialize({ token, controller: { signal } }: Connection): Promise<Transport> {
  const headers = new Headers({
    'Authorization': token,
    'Content-Type': 'application/json',
    'Accept': 'application/json, text/event-stream',
  })
  const transport = { headers, sequence: 0 }
  try {
    const initialized = await post(transport, signal, 'initialize', {
      protocolVersion: PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: 'PaperBrain', version: '1.0.0' },
    })
    if (typeof initialized.protocolVersion !== 'string')
      throw new TypeError('腾讯文档没有返回有效的协议版本。')
    headers.set('MCP-Protocol-Version', initialized.protocolVersion)
    await post(transport, signal, 'notifications/initialized')
    signal.throwIfAborted()
    return transport
  }
  catch (error) {
    releaseTransport(transport)
    throw error
  }
}

/**
 * @description 共享并发握手，仅缓存服务端分配会话标识的传输。
 */
async function acquireTransport(connection: Connection): Promise<{ transport: Transport, temporary: boolean }> {
  if (connection.transport)
    return { transport: connection.transport, temporary: false }
  if (connection.pending) {
    const transport = await connection.pending
    if (transport.headers.has(SESSION_HEADER))
      return { transport, temporary: false }
    return { transport: await initialize(connection), temporary: true }
  }
  const pending = initialize(connection)
  connection.pending = pending
  try {
    const transport = await pending
    if (!transport.headers.has(SESSION_HEADER))
      return { transport, temporary: true }
    if (connection.controller.signal.aborted) {
      releaseTransport(transport)
      connection.controller.signal.throwIfAborted()
    }
    connection.transport = transport
    return { transport, temporary: false }
  }
  finally {
    connection.pending = undefined
  }
}

/**
 * @description 丢弃设备库的 MCP 会话并中止正在处理的请求。
 */
export function closeMcpSession(core: Core): void {
  const connection = connections.get(core)
  if (!connection)
    return
  connections.delete(core)
  clearTimeout(connection.idle)
  connection.controller.abort(new Error('腾讯文档连接已断开或变更。'))
  if (connection.transport)
    releaseTransport(connection.transport)
}

/**
 * @description 使用当前设备令牌调用腾讯文档工具。
 * @remarks 仅在服务端确认会话失效时重试一次读操作；写请求始终只发送一次。
 */
export async function callTool(core: Core, token: string, name: McpTool, args: Record<string, unknown>): Promise<Record<string, unknown>> {
  let connection = connections.get(core)
  if (!connection || connection.token !== token) {
    closeMcpSession(core)
    connection = {
      token,
      controller: new AbortController(),
      active: 0,
    }
    connections.set(core, connection)
  }
  clearTimeout(connection.idle)
  connection.active++
  const current = connection
  const call = async () => {
    const { transport, temporary } = await acquireTransport(current)
    try {
      return readToolResult(await post(transport, current.controller.signal, 'tools/call', { name, arguments: args }))
    }
    catch (error) {
      if (error instanceof SessionExpiredError && current.transport === transport)
        current.transport = undefined
      throw error
    }
    finally {
      if (temporary)
        releaseTransport(transport)
    }
  }
  try {
    try {
      return await call()
    }
    catch (error) {
      if (!(error instanceof SessionExpiredError) || (name !== 'manage.folder_list' && name !== 'manage.query_file_info'))
        throw error
      current.controller.signal.throwIfAborted()
      return await call()
    }
  }
  finally {
    current.active--
    if (current.active === 0 && connections.get(core) === current) {
      if (current.transport)
        current.idle = setTimeout(closeMcpSession, IDLE_TIMEOUT, core).unref()
      else
        connections.delete(core)
    }
  }
}

app.once('will-quit', () => {
  for (const core of connections.keys())
    closeMcpSession(core)
})
