import { type drive_v3 } from '@googleapis/drive'
import { authorize, DRIVE_FILE_SCOPE } from '@main/domains/cloudDocs/googleDocs/oauth'
import { type Core } from '@main/infra/core'
import { appFetch } from '@main/infra/proxy'
import { isRecord } from '@main/infra/records'
import { defineSecureSetting, readLocalSetting, writeLocalSetting } from '@main/infra/secureSettings'
import { createTokenStore } from '@main/infra/tokenStore'
import { CancelledError } from '@shared/cancelledError'
import { type GoogleDocsConnection, type GoogleDocsDisconnectResult, type GoogleDocsFile, type GoogleDocsFilePage, type GoogleDocsStatus, isGoogleOAuthClientId } from '@shared/cloudDocs/googleDocs'
import { safeStorage, shell } from 'electron'
import log from 'electron-log/main'

/**
 * @description 加密保存的 Google OAuth 令牌及其过期时间。
 */
interface Tokens {
  accessToken: string
  refreshToken: string
  canUpload: boolean
  expiresAt: number
  refreshExpiresAt?: number
}

/**
 * @description 仅在主进程解密的 Google Docs 连接。
 */
interface Credentials extends Omit<GoogleDocsConnection, 'canUpload'>, Tokens {
  clientId: string
}

/**
 * @description Google API 错误中可用于提示用户的状态码和错误原因。
 */
class GoogleResponseError extends Error {
  /**
   * @description 保存 Google 返回的 HTTP 状态与稳定错误原因。
   * @param status Google 返回的 HTTP 状态码。
   * @param reason Google 返回的机器可读错误原因。
   */
  constructor(readonly status: number, readonly reason?: string) {
    super('Google API 请求失败。')
  }
}

const KEY = 'googleDocs.connection'
const CLIENT_ID_KEY = 'googleDocs.clientId'
const CLIENT_SECRET_KEY = 'googleDocs.clientSecret'
const CLIENT_SECRET_FORMAT = /^[^\s\p{Cc}]{1,1024}$/u
const DRIVE_API = 'https://www.googleapis.com/drive/v3'
const DOC_MIME = 'application/vnd.google-apps.document'
const TOKEN_API = 'https://oauth2.googleapis.com/token'
const REVOKE_API = 'https://oauth2.googleapis.com/revoke'
let connecting: AbortController | undefined
let savingClient = false
let connectionRevision = 0

/**
 * @description 校验本机保存的 Google Docs 连接字段。
 */
function parseCredentials(value: unknown): Credentials {
  if (isRecord(value)
    && typeof value.name === 'string' && value.name
    && typeof value.clientId === 'string' && isGoogleOAuthClientId(value.clientId)
    && (value.email === undefined || typeof value.email === 'string')
    && typeof value.accessToken === 'string' && value.accessToken
    && typeof value.refreshToken === 'string' && value.refreshToken
    && (value.canUpload === undefined || typeof value.canUpload === 'boolean')
    && typeof value.expiresAt === 'number' && Number.isFinite(value.expiresAt)
    && (value.refreshExpiresAt === undefined || (typeof value.refreshExpiresAt === 'number' && Number.isFinite(value.refreshExpiresAt)))) {
    return {
      name: value.name,
      clientId: value.clientId,
      email: value.email,
      accessToken: value.accessToken,
      refreshToken: value.refreshToken,
      canUpload: value.canUpload === true,
      expiresAt: value.expiresAt,
      refreshExpiresAt: value.refreshExpiresAt,
    }
  }
  throw new Error('连接记录格式无效。')
}

const connection = defineSecureSetting(KEY, parseCredentials, '无法读取本机 Google Docs 连接，请断开后重新授权。')
const clientSecretSetting = defineSecureSetting(
  CLIENT_SECRET_KEY,
  (value) => {
    if (typeof value === 'string' && CLIENT_SECRET_FORMAT.test(value))
      return value
    throw new Error('密钥格式无效。')
  },
  '无法读取 Google OAuth Client Secret。请断开连接后，在 Google Docs 设置中重新保存密钥。',
  'text',
)

/**
 * @description 从 Google 错误响应中提取稳定的机器错误原因。
 * @param value 未解析的响应内容。
 * @returns Google 错误原因；无法提取时返回 undefined。
 */
function readErrorReason(value: unknown): string | undefined {
  if (!isRecord(value))
    return undefined
  if (typeof value.error === 'string')
    return value.error
  if (!isRecord(value.error))
    return undefined
  if (typeof value.error.status === 'string')
    return value.error.status
  if (Array.isArray(value.error.errors)) {
    const first = value.error.errors.find(isRecord)
    if (first && typeof first.reason === 'string')
      return first.reason
  }
  return undefined
}

/**
 * @description 通过应用网络代理请求 Google JSON API，并限制请求时间与重定向。
 * @param url Google API 地址。
 * @param init Fetch 请求配置。
 * @param operation 当前操作名称。
 * @param signal 可选的取消信号。
 * @returns Google 返回的 JSON 对象。
 */
async function requestJson<T>(url: string, init: RequestInit, operation: string, signal?: AbortSignal): Promise<T> {
  const timeout = AbortSignal.timeout(20_000)
  let response: Response
  try {
    response = await appFetch(url, {
      ...init,
      redirect: 'error',
      signal: signal
        ? AbortSignal.any([signal, timeout])
        : timeout,
    })
  }
  catch {
    if (signal?.aborted)
      throw new CancelledError('已取消 Google 授权。')
    throw new Error(`${operation}失败，请检查网络连接后重试。`)
  }
  let payload: unknown
  try {
    payload = await response.json()
  }
  catch {
    throw new GoogleResponseError(response.status)
  }
  if (!response.ok)
    throw new GoogleResponseError(response.status, readErrorReason(payload))
  if (!isRecord(payload))
    throw new Error(`${operation}失败：Google 返回了无效数据。`)
  return payload as T
}

/**
 * @description 将 Google API 响应错误转换为可操作的提示，并记录不含凭证的诊断信息。
 * @param operation 当前操作名称。
 * @param error 原始错误。
 * @returns 面向用户的错误。
 */
function toGoogleError(operation: string, error: unknown): Error {
  const responseError = error instanceof GoogleResponseError
    ? error
    : isRecord(error) && isRecord(error.response) && typeof error.response.status === 'number'
      ? new GoogleResponseError(error.response.status, readErrorReason(error.response.data))
      : undefined
  if (responseError) {
    log.scope('google-docs').warn(`${operation}失败`, { status: responseError.status })
    if (responseError.reason === 'invalid_client')
      return new Error('Google 拒绝了 OAuth 客户端，请检查 Client ID 和 Client Secret 是否来自同一个桌面应用。')
    if (responseError.status === 401 || responseError.reason === 'invalid_grant')
      return new Error('Google 授权已失效，请断开后重新授权。')
    if (responseError.status === 403)
      return new Error('Google 拒绝了访问。请检查 Drive API 是否已启用、授权范围和账号组织策略。')
    if (responseError.status === 429)
      return new Error('Google Drive 请求频率过高，请稍后重试。')
    return new Error(`${operation}失败（Google HTTP ${responseError.status}）。`)
  }
  if (error instanceof Error)
    return error
  return new Error(`${operation}失败，请重试。`)
}

/**
 * @description 校验并整理 Google OAuth 令牌响应。
 * @param value 未解析的令牌响应。
 * @param previous 已连接账号，续期时用于保留未轮换的字段。
 * @returns 更新后的令牌字段。
 */
function parseTokens(value: unknown, previous?: Credentials): Tokens {
  if (!isRecord(value))
    throw new Error('Google 没有返回有效的令牌。')
  const expiresIn = Number(value.expires_in)
  const accessToken = value.access_token
  const refreshToken = typeof value.refresh_token === 'string' && value.refresh_token
    ? value.refresh_token
    : previous?.refreshToken
  const refreshExpiresIn = Number(value.refresh_token_expires_in)
  if (typeof accessToken !== 'string' || !accessToken || !Number.isFinite(expiresIn) || expiresIn <= 0)
    throw new Error('Google 没有返回有效的访问令牌。')
  if (!refreshToken)
    throw new Error('Google 没有返回续期令牌，请重新发起授权。')
  return {
    accessToken,
    refreshToken,
    canUpload: typeof value.scope === 'string'
      ? value.scope.split(/\s+/).includes(DRIVE_FILE_SCOPE)
      : previous?.canUpload ?? false,
    expiresAt: Date.now() + expiresIn * 1000,
    refreshExpiresAt: Number.isFinite(refreshExpiresIn) && refreshExpiresIn > 0
      ? Date.now() + refreshExpiresIn * 1000
      : previous?.refreshExpiresAt,
  }
}

/**
 * @description 使用授权码交换 Google 访问令牌和续期令牌。
 * @param clientId Google 桌面端 OAuth 客户端标识。
 * @param clientSecret 同一客户端的可选密钥。
 * @param code Google 返回的授权码。
 * @param verifier 本次 PKCE verifier。
 * @param redirectUri 本次授权使用的本机回调地址。
 * @param signal 授权取消信号。
 * @returns 令牌字段。
 */
async function exchangeCode(clientId: string, clientSecret: string, code: string, verifier: string, redirectUri: string, signal: AbortSignal): Promise<Tokens> {
  const body = new URLSearchParams({
    client_id: clientId,
    code,
    code_verifier: verifier,
    grant_type: 'authorization_code',
    redirect_uri: redirectUri,
  })
  if (clientSecret)
    body.set('client_secret', clientSecret)
  try {
    const value = await requestJson<unknown>(TOKEN_API, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
    }, '获取 Google 令牌', signal)
    return parseTokens(value)
  }
  catch (error) {
    throw toGoogleError('获取 Google 令牌', error)
  }
}

/**
 * @description 读取授权账号的显示名与邮箱。
 * @param accessToken 当前 Google 访问令牌。
 * @param signal 授权取消信号。
 * @returns Google Drive 账号信息。
 */
async function readAccount(accessToken: string, signal: AbortSignal): Promise<Omit<GoogleDocsConnection, 'canUpload'>> {
  const url = new URL(`${DRIVE_API}/about`)
  url.searchParams.set('fields', 'user(displayName,emailAddress)')
  const headers = new Headers({ Authorization: `Bearer ${accessToken}` })
  try {
    const value = await requestJson<unknown>(url.href, { headers }, '读取 Google 账号', signal)
    if (!isRecord(value) || !isRecord(value.user))
      throw new Error('Google 没有返回有效的账号信息。')
    return {
      name: typeof value.user.displayName === 'string' && value.user.displayName
        ? value.user.displayName
        : 'Google 用户',
      email: typeof value.user.emailAddress === 'string'
        ? value.user.emailAddress
        : undefined,
    }
  }
  catch (error) {
    throw toGoogleError('读取 Google 账号', error)
  }
}

/**
 * @description 查询当前本机 Google Docs 连接状态。
 * @param core 当前应用核心状态。
 * @returns 已配置状态和账号信息。
 */
export async function connectionStatus(core: Core): Promise<GoogleDocsStatus> {
  const clientId = readLocalSetting(core, CLIENT_ID_KEY) ?? ''
  const stored = await connection.read(core)
  return {
    configured: isGoogleOAuthClientId(clientId),
    clientId,
    hasClientSecret: !!clientSecretSetting.loadRaw(core),
    connection: stored
      ? { name: stored.name, email: stored.email, canUpload: stored.canUpload }
      : null,
  }
}

/**
 * @description 保存本机 Google 桌面端 OAuth 客户端配置。
 * @param core 当前应用核心状态。
 * @param clientId 用户输入的客户端标识；空字符串会清除配置。
 * @param clientSecret 新密钥；空字符串会清除密钥，省略时仅在客户端标识不变的情况下保留。
 * @returns 更新后的连接状态。
 * @remarks 连接账号或正在授权时不可修改。
 */
export async function setClientId(core: Core, clientId: string, clientSecret?: string): Promise<GoogleDocsStatus> {
  if (clientId && !isGoogleOAuthClientId(clientId))
    throw new TypeError('Google OAuth Client ID 格式无效。')
  if (clientSecret && (!clientId || !CLIENT_SECRET_FORMAT.test(clientSecret)))
    throw new TypeError('请填写有效的 Google OAuth Client ID 和 Client Secret。')
  if (savingClient)
    throw new Error('正在保存 Google OAuth 客户端配置。')
  if (connecting)
    throw new Error('Google 授权进行中，无法修改 OAuth 客户端配置。')
  if (connection.loadRaw(core))
    throw new Error('请先断开当前 Google 账号连接。')
  savingClient = true
  try {
    let encryptedSecret = ''
    if (clientSecret) {
      try {
        if (!(await safeStorage.isAsyncEncryptionAvailable()))
          throw new Error('系统加密存储不可用。')
        encryptedSecret = await clientSecretSetting.prepare(clientSecret)
      }
      catch {
        throw new Error('无法加密保存 Google OAuth Client Secret。请检查系统加密存储后重试。')
      }
    }
    const updateSecret = clientSecret !== undefined || clientId !== (readLocalSetting(core, CLIENT_ID_KEY) ?? '')
    core.localHandle.raw.transaction(() => {
      writeLocalSetting(core, CLIENT_ID_KEY, clientId || undefined)
      if (updateSecret) {
        if (encryptedSecret)
          clientSecretSetting.commit(core, encryptedSecret)
        else
          clientSecretSetting.clear(core)
      }
    })()
    return connectionStatus(core)
  }
  finally {
    savingClient = false
  }
}

/**
 * @description 打开系统浏览器完成 Google 账号授权并加密保存本机连接。
 * @param core 当前应用核心状态。
 * @returns 授权账号信息。
 */
export async function connect(core: Core): Promise<GoogleDocsConnection> {
  if (savingClient)
    throw new Error('正在保存 Google OAuth 客户端配置。')
  const clientId = (readLocalSetting(core, CLIENT_ID_KEY) ?? '')
  if (!isGoogleOAuthClientId(clientId))
    throw new Error('PaperBrain 尚未配置 Google OAuth Client ID。')
  if (connecting)
    throw new Error('Google 授权已在进行中。')
  if (connection.loadRaw(core))
    throw new Error('请先断开当前 Google 账号连接。')
  const controller = new AbortController()
  connecting = controller
  try {
    if (!(await safeStorage.isAsyncEncryptionAvailable()))
      throw new Error('系统加密存储不可用，无法保存 Google 授权。')
    const clientSecret = await clientSecretSetting.read(core) ?? ''
    const { code, verifier, redirectUri } = await authorize(clientId, controller.signal)
    const tokens = await exchangeCode(clientId, clientSecret, code, verifier, redirectUri, controller.signal)
    const account = await readAccount(tokens.accessToken, controller.signal)
    const credentials: Credentials = {
      ...account,
      clientId,
      ...tokens,
    }
    await connection.write(core, credentials, () => controller.signal.throwIfAborted())
    connectionRevision++
    return { ...account, canUpload: tokens.canUpload }
  }
  catch (error) {
    if (controller.signal.aborted)
      throw new CancelledError('已取消 Google 授权。')
    throw error
  }
  finally {
    connecting = undefined
  }
}

/**
 * @description 取消当前正在进行的 Google 授权。
 */
export function cancelConnect(): void {
  connecting?.abort()
}

const getCredentials = createTokenStore({
  setting: connection,
  missingMessage: '请先在 Google Docs 设置中连接 Google 账号。',
  expiredMessage: 'Google 授权已过期，请断开后重新授权。',
  changedMessage: 'Google 连接已断开或变更。',
  mapRefreshError: error => toGoogleError('续期 Google 授权', error),
  refresh: async (core, current, assertCurrent) => {
    const clientSecret = await clientSecretSetting.read(core)
    assertCurrent()
    const body = new URLSearchParams({
      client_id: current.clientId,
      grant_type: 'refresh_token',
      refresh_token: current.refreshToken,
    })
    if (clientSecret)
      body.set('client_secret', clientSecret)
    const value = await requestJson<unknown>(TOKEN_API, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
    }, '续期 Google 授权')
    return {
      ...current,
      ...parseTokens(value, current),
    }
  },
})

/**
 * @description 创建使用应用代理和当前访问令牌的 Google Drive SDK 客户端。
 * @param accessToken Google Drive 访问令牌。
 * @param assertCurrent 每次实际发送请求前核对授权，覆盖 SDK 内部重试。
 * @returns 配置好的 Drive v3 客户端。
 */
async function createDriveClient(accessToken: string, assertCurrent: () => void): Promise<drive_v3.Drive> {
  const { drive } = await import('@googleapis/drive')
  return drive({
    version: 'v3',
    fetchImplementation: (input, init) => {
      assertCurrent()
      const headers = new Headers(init?.headers)
      headers.set('Authorization', `Bearer ${accessToken}`)
      const timeout = AbortSignal.timeout(20_000)
      return appFetch(String(input), {
        ...init,
        headers,
        redirect: 'error',
        signal: init?.signal
          ? AbortSignal.any([init.signal, timeout])
          : timeout,
      })
    },
  })
}

/**
 * @description 使用当前账号请求 Google Drive SDK；访问令牌失效时自动续期并重试一次。
 * @param core 当前应用核心状态。
 * @param operation 当前操作名称。
 * @param request 使用已授权 Drive 客户端执行的请求。
 * @param revision 上传发起时的授权代次，列表读取不传。
 * @returns Google Drive SDK 请求结果。
 */
async function authorizedDrive<T>(core: Core, operation: string, request: (client: drive_v3.Drive) => Promise<T>, revision?: number): Promise<T> {
  const assertCurrent = () => {
    if (revision !== undefined && revision !== connectionRevision)
      throw new Error('Google 账号连接已变更，请确认账号后重新上传。')
  }
  const run = async (credentials: Credentials) => {
    if (revision !== undefined && !credentials.canUpload)
      throw new Error('请在云文档设置中重新连接 Google 账号，并授予创建文档的权限。')
    const client = await createDriveClient(credentials.accessToken, assertCurrent)
    assertCurrent()
    return request(client)
  }
  assertCurrent()
  let credentials = await getCredentials(core)
  try {
    return await run(credentials)
  }
  catch (error) {
    const responseError = error instanceof GoogleResponseError
      ? error
      : isRecord(error) && isRecord(error.response) && typeof error.response.status === 'number'
        ? new GoogleResponseError(error.response.status, readErrorReason(error.response.data))
        : undefined
    if (responseError?.status !== 401)
      throw toGoogleError(operation, error)
  }
  assertCurrent()
  credentials = await getCredentials(core, true)
  try {
    return await run(credentials)
  }
  catch (error) {
    throw toGoogleError(operation, error)
  }
}

/**
 * @description 将 Drive 列表响应校验为 Google Docs 页面。
 * @param value Google Drive 返回的原始响应。
 * @returns 校验后的文档条目、分页标记和搜索完整性。
 */
function parseFilePage(value: unknown): GoogleDocsFilePage {
  if (!isRecord(value) || !Array.isArray(value.files))
    throw new Error('Google 没有返回有效的文档列表。')
  const files: GoogleDocsFile[] = []
  for (const item of value.files) {
    if (!isRecord(item) || item.mimeType !== 'application/vnd.google-apps.document'
      || typeof item.id !== 'string' || !/^[\w-]{1,256}$/.test(item.id)
      || typeof item.name !== 'string') {
      log.scope('google-docs').warn('Google 文档列表包含无效条目。')
      continue
    }
    files.push({
      id: item.id,
      name: item.name,
      modifiedTime: typeof item.modifiedTime === 'string'
        ? item.modifiedTime
        : undefined,
    })
  }
  if (value.nextPageToken !== undefined
    && (typeof value.nextPageToken !== 'string' || value.nextPageToken.length > 4096)) {
    throw new Error('Google 返回了无效的文档分页标记。')
  }
  return {
    files,
    nextPageToken: typeof value.nextPageToken === 'string'
      ? value.nextPageToken
      : undefined,
    incompleteSearch: value.incompleteSearch === true,
  }
}

/**
 * @description 列出当前账号可访问的 Google Docs，包括共享云端硬盘中的文档。
 * @param core 当前应用核心状态。
 * @param pageToken 可选的 Google Drive 分页标记。
 * @returns 当前页文档及后续分页状态。
 */
export async function listDocuments(core: Core, pageToken?: string): Promise<GoogleDocsFilePage> {
  try {
    return parseFilePage(await authorizedDrive(core, '读取 Google Docs 列表', async client => (
      await client.files.list({
        corpora: 'allDrives',
        includeItemsFromAllDrives: true,
        supportsAllDrives: true,
        spaces: 'drive',
        q: `mimeType = '${DOC_MIME}' and trashed = false`,
        pageSize: 50,
        orderBy: 'modifiedTime desc',
        fields: 'nextPageToken,incompleteSearch,files(id,name,mimeType,modifiedTime)',
        pageToken,
      })
    ).data))
  }
  catch (error) {
    throw toGoogleError('读取 Google Docs 列表', error)
  }
}

/**
 * @description 在准备正文前绑定当前授权。正常令牌续期不改变连接，断开或重新授权会使旧上传失效。
 */
export function bindUpload(core: Core): (title: string, markdown: string) => Promise<GoogleDocsFile> {
  const revision = connectionRevision
  if (!connection.loadRaw(core))
    throw new Error('请先在 Google Docs 设置中连接 Google 账号。')
  return (title, markdown) => importMarkdown(core, title, markdown, revision)
}

/**
 * @description 在 Google Drive 根目录将 Markdown 转换为可编辑文档。
 * @remarks 转换和建档在同一个 multipart 请求中完成，调用方保证正文不超过 5 MB。
 */
async function importMarkdown(core: Core, title: string, markdown: string, revision: number): Promise<GoogleDocsFile> {
  const about = await authorizedDrive(core, '检查 Google Docs 导入格式', async client => (
    await client.about.get({ fields: 'importFormats' })
  ).data, revision)
  const importFormats: unknown = about?.importFormats
  const markdownMime = isRecord(importFormats) && ['text/markdown', 'text/x-markdown'].find((mime) => {
    const targets = importFormats[mime]
    return Array.isArray(targets) && targets.includes(DOC_MIME)
  })
  if (!markdownMime)
    throw new Error('当前 Google 账号未提供 Markdown 转换为文档的格式。')

  const file = await authorizedDrive(core, '上传 Markdown 到 Google Docs', async client => (
    await client.files.create({
      requestBody: { name: title, mimeType: DOC_MIME },
      media: { mimeType: markdownMime, body: markdown },
      fields: 'id,name',
    })
  ).data, revision)
  if (typeof file.id !== 'string' || !/^[\w-]{1,256}$/u.test(file.id))
    throw new Error('Google 未返回有效的文档标识，请刷新文档列表确认创建结果。')
  return {
    id: file.id,
    name: typeof file.name === 'string'
      ? file.name
      : title,
  }
}

/**
 * @description 撤销 Google 令牌并清除本机连接密文。
 * @param core 当前应用核心状态。
 * @returns Google 是否确认撤销；无网络或本机密文损坏时返回 false。
 */
export async function disconnect(core: Core): Promise<GoogleDocsDisconnectResult> {
  cancelConnect()
  connectionRevision++
  const raw = connection.loadRaw(core)
  if (!raw)
    return { revoked: true }
  let revoked = false
  try {
    const credentials = await connection.decrypt(raw)
    const response = await appFetch(REVOKE_API, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token: credentials.refreshToken }),
      redirect: 'error',
      signal: AbortSignal.timeout(20_000),
    })
    if (!response.ok)
      throw new Error(`Google HTTP ${response.status}`)
    revoked = true
  }
  catch (error) {
    log.scope('google-docs').warn('无法向 Google 撤销授权；本机令牌仍将清除。', error instanceof Error
      ? error.name
      : '未知错误')
  }
  connection.clear(core)
  connectionRevision++
  return { revoked }
}

/**
 * @description 在系统浏览器中打开指定 Google Docs 文档。
 * @param fileId Google Drive 文件标识。
 */
export async function openDocument(fileId: string): Promise<void> {
  const url = `https://docs.google.com/document/d/${encodeURIComponent(fileId)}/edit`
  try {
    await shell.openExternal(url)
  }
  catch {
    throw new Error('无法打开 Google Docs 文档。')
  }
}
