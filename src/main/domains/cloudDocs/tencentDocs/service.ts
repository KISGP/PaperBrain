import type { McpTool } from '@main/domains/cloudDocs/tencentDocs/mcp'
import type { Core } from '@main/infra/core'
import type { TencentDocsEntry, TencentDocsPage, TencentDocsStatus } from '@shared/cloudDocs/tencentDocs'
import { randomBytes } from 'node:crypto'
import { callTool, closeMcpSession } from '@main/domains/cloudDocs/tencentDocs/mcp'
import { appFetch } from '@main/infra/proxy'
import { isRecord } from '@main/infra/records'
import { defineSecureSetting } from '@main/infra/secureSettings'
import { CancelledError } from '@shared/cancelledError'
import { safeStorage, shell } from 'electron'
import log from 'electron-log/main'

const KEY = 'tencentDocs.token'
const TOKEN_FORMAT = /^[\u0021-\u007E]{1,4096}$/u
const AUTH_DURATION_MS = 5 * 60_000

let authorization: { core: Core, code: string, expiresAt: number, checking: boolean } | undefined

/**
 * @description 校验腾讯文档个人令牌的文本格式。
 */
function parseSecret(value: unknown): string {
  if (typeof value === 'string' && TOKEN_FORMAT.test(value))
    return value
  throw new Error('凭证格式无效。')
}

const personalToken = defineSecureSetting(KEY, parseSecret, '无法读取腾讯文档凭证，请重新连接。', 'text')

/**
 * @description 使用当前设备库仍有效的凭证发起 MCP 请求。
 */
async function callPersonalTool(core: Core, name: McpTool, args: Record<string, unknown>): Promise<Record<string, unknown>> {
  const raw = personalToken.loadRaw(core)
  const token = raw === undefined
    ? undefined
    : await personalToken.decrypt(raw, true)
  if (!token)
    throw new Error('请先在云文档设置中连接腾讯文档。')
  if (personalToken.loadRaw(core) !== raw)
    throw new Error('腾讯文档连接已断开或变更。')
  return callTool(core, token, name, args)
}

/**
 * @description 查询本机凭证与待确认的授权状态。
 */
export async function connectionStatus(core: Core): Promise<TencentDocsStatus> {
  return {
    connected: Boolean(await personalToken.read(core, true)),
    authorizing: authorization?.core === core && authorization.expiresAt > Date.now(),
  }
}

/**
 * @description 在系统浏览器打开腾讯文档个人账号授权页。
 * @remarks 授权码只在主进程内存中保存。
 */
export async function startAuthorization(core: Core): Promise<void> {
  if (authorization?.checking)
    throw new Error('正在获取腾讯文档授权，请稍候。')
  const code = randomBytes(8).toString('hex')
  const attempt = {
    core,
    code,
    expiresAt: Date.now() + AUTH_DURATION_MS,
    checking: false,
  }
  const url = new URL('https://docs.qq.com/scenario/open-claw.html')
  url.search = new URLSearchParams({
    nlc: '1',
    authType: '1',
    code,
    mcp_source: 'desktop',
  }).toString()
  authorization = attempt
  try {
    await shell.openExternal(url.href)
  }
  catch {
    if (authorization === attempt)
      authorization = undefined
    throw new Error('无法打开腾讯文档授权页。')
  }
}

/**
 * @description 用户在浏览器确认授权后获取 Token 并加密存入设备库。
 */
export async function finishAuthorization(core: Core): Promise<void> {
  const attempt = authorization
  if (attempt?.core !== core || attempt.expiresAt <= Date.now())
    throw new Error('腾讯文档授权已过期，请重新发起授权。')
  if (attempt.checking)
    throw new Error('正在获取腾讯文档授权，请稍候。')
  attempt.checking = true
  try {
    const url = new URL('https://docs.qq.com/oauth/v2/mcp/token/get')
    url.searchParams.set('code', attempt.code)
    const value: unknown = await appFetch(url.href, {
      redirect: 'error',
      signal: AbortSignal.timeout(20_000),
    }).then(async (response) => {
      if (!response.ok) {
        await response.body?.cancel()
        throw new Error('腾讯文档授权请求失败。')
      }
      return response.json()
    }).catch(() => {
      throw new Error('无法获取腾讯文档授权，请检查网络后重试。')
    })
    if (!isRecord(value))
      throw new Error('腾讯文档返回了无效的授权结果。')

    const data = isRecord(value.data)
      ? value.data
      : undefined
    const token = data?.token
    if (typeof token !== 'string' || !TOKEN_FORMAT.test(token) || token === 'null') {
      if (Number(value.ret) === 11510 && data?.expired !== true)
        throw new Error('请先在浏览器中完成腾讯文档授权，再获取授权结果。')
      if (Number(value.ret) === 400007)
        throw new Error('腾讯文档提示此操作需要 VIP 权限。')
      if (authorization === attempt)
        authorization = undefined
      throw new Error('腾讯文档未返回有效授权，请重新发起授权。')
    }
    if (!(await safeStorage.isAsyncEncryptionAvailable()))
      throw new Error('系统加密存储不可用，无法保存腾讯文档授权。')
    await personalToken.write(core, token, () => {
      if (authorization !== attempt)
        throw new CancelledError('本次腾讯文档授权已取消。')
      closeMcpSession(core)
    })
    authorization = undefined
  }
  finally {
    attempt.checking = false
  }
}

/**
 * @description 结束待确认的授权并删除本机腾讯文档凭证。
 */
export function disconnect(core: Core): void {
  if (authorization?.core === core)
    authorization = undefined
  personalToken.clear(core)
  closeMcpSession(core)
}

/**
 * @description 只接受腾讯文档官网的 HTTPS 地址。
 */
export function documentUrl(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > 4096)
    return undefined
  const url = URL.parse(value)
  if (url?.origin !== 'https://docs.qq.com' || url.username || url.password)
    return undefined
  return url.href
}

/**
 * @description 读取当前个人目录中的一页文件和文件夹。
 */
export async function listDocuments(core: Core, folderId: string | undefined, start: number): Promise<TencentDocsPage> {
  const value = await callPersonalTool(core, 'manage.folder_list', { folder_id: folderId, start: start || undefined })
  if (!Array.isArray(value.list) || typeof value.finish !== 'boolean')
    throw new TypeError('腾讯文档没有返回有效的文档列表。')
  const entries: TencentDocsEntry[] = []
  for (const item of value.list as unknown[]) {
    if (!isRecord(item) || typeof item.id !== 'string' || !item.id
      || typeof item.title !== 'string' || typeof item.is_folder !== 'boolean') {
      log.scope('tencent-docs').warn('腾讯文档列表包含无效条目。')
      continue
    }
    entries.push({
      id: item.id,
      title: item.title,
      isFolder: item.is_folder,
      url: item.is_folder
        ? undefined
        : documentUrl(item.url),
    })
  }
  // 空页没有可用于推进偏移量的记录。
  return {
    entries,
    nextStart: value.finish || value.list.length === 0
      ? undefined
      : start + value.list.length,
  }
}

/**
 * @description 在个人根目录或所选文件夹中创建空白智能文档。
 */
export async function createDocument(core: Core, title: string, folderId?: string): Promise<TencentDocsEntry> {
  const value = await callPersonalTool(core, 'manage.create_file', { title, file_type: 'smartcanvas', parent_id: folderId })
  if (typeof value.file_id !== 'string' || !value.file_id)
    throw new Error('腾讯文档没有返回新文档标识，请刷新目录确认创建结果。')
  return {
    id: value.file_id,
    title: typeof value.title === 'string'
      ? value.title
      : title,
    isFolder: false,
    url: documentUrl(value.url),
  }
}

/**
 * @description 判断指定文件能否在 PaperBrain 中追加正文。
 */
export async function isSmartDocument(core: Core, fileId: string): Promise<boolean> {
  const value = await callPersonalTool(core, 'manage.query_file_info', { file_id: fileId })
  return value.type === 'smartcanvas'
}

/**
 * @description 在腾讯智能文档末尾追加正文。
 */
export async function appendDocument(core: Core, fileId: string, content: string): Promise<void> {
  await callPersonalTool(core, 'smartcanvas.edit', {
    file_id: fileId,
    action: 'INSERT_AFTER',
    content,
  })
}

/**
 * @description 在系统浏览器打开腾讯文档网页编辑器。
 */
export async function openDocument(value: unknown): Promise<void> {
  const url = documentUrl(value)
  if (!url)
    throw new TypeError('腾讯文档地址无效。')
  try {
    await shell.openExternal(url)
  }
  catch {
    throw new Error('无法打开腾讯文档。')
  }
}
