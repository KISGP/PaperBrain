import type { OAuthTokenResponse } from '@main/domains/cloudDocs/feishu/deviceAuth'
import type { Core } from '@main/infra/core'
import type { FeishuComponentAuth, FeishuConnection, FeishuFile, FeishuFileAction, FeishuFileActionResult, FeishuFilePage, FeishuRegistrationStatus, FeishuSearchPage, FeishuWikiNodePage, FeishuWikiSpacePage } from '@shared/cloudDocs/feishu'
import { createHash, randomBytes } from 'node:crypto'
import { createApiClient, request, sdkData } from '@main/domains/cloudDocs/feishu/api'
import { authorizeDevice, refreshDeviceToken } from '@main/domains/cloudDocs/feishu/deviceAuth'
import { authorize } from '@main/domains/cloudDocs/feishu/oauth'
import { registerApplication } from '@main/domains/cloudDocs/feishu/registration'
import { defineSecureSetting } from '@main/infra/secureSettings'
import { createTokenStore } from '@main/infra/tokenStore'
import { CancelledError } from '@shared/cancelledError'
import { FEISHU_DOCUMENT_WRITE_SCOPE, isFeishuMovableFileType } from '@shared/cloudDocs/feishu'
import { safeStorage, shell } from 'electron'

/**
 * @description 加密保存的用户令牌及轮换时间。
 */
interface Tokens {
  accessToken: string
  refreshToken: string
  expiresAt: number
  refreshExpiresAt: number
  canImportMarkdown?: boolean
}

/**
 * @description 飞书自建应用的凭证。
 */
interface ApplicationCredentials {
  appId: string
  appSecret: string
}

/**
 * @description 仅在主进程解密的飞书连接。
 */
interface Credentials extends Omit<FeishuConnection, 'canImportMarkdown'>, Tokens, ApplicationCredentials {
  openId: string
  authFlow?: 'device'
}

/**
 * @description 当前用户访问令牌下可复用的云空间与组件鉴权数据。
 */
interface DriveLookups {
  accessToken: string
  rootFolder?: Promise<string>
  ticket?: { value: string, expiresAt: number }
  pendingTicket?: Promise<string>
}

const KEY = 'feishu.connection'
const APPLICATION_KEY = 'feishu.registered-application'
const API = 'https://open.feishu.cn/open-apis'
const TOKEN_URL = 'https://open.feishu.cn/open-apis/authen/v2/oauth/token'
let connecting: AbortController | undefined
let registrationLink: Omit<FeishuRegistrationStatus, 'hasApplication'> | undefined
let apiClient: ReturnType<typeof createApiClient> | undefined
const driveLookups = new WeakMap<Core, DriveLookups>()

const connection = defineSecureSetting(KEY, parseCredentials, '无法读取本机飞书连接。请断开后重新授权。')
const registeredApplication = defineSecureSetting(APPLICATION_KEY, parseApplicationCredentials, '无法读取本机飞书应用凭证。请清除本机应用凭证后重新绑定。')

/**
 * @description 校验本机保存的飞书连接字段。
 */
function parseCredentials(data: unknown): Credentials {
  const value = data as Partial<Credentials> | null
  if (value && value.appId && typeof value.appId === 'string'
    && value.appSecret && typeof value.appSecret === 'string'
    && typeof value.name === 'string' && typeof value.openId === 'string' && value.openId
    && value.accessToken && typeof value.accessToken === 'string'
    && value.refreshToken && typeof value.refreshToken === 'string'
    && typeof value.expiresAt === 'number' && Number.isFinite(value.expiresAt)
    && typeof value.refreshExpiresAt === 'number' && Number.isFinite(value.refreshExpiresAt)
    && (value.canImportMarkdown === undefined || typeof value.canImportMarkdown === 'boolean')
    && (value.authFlow === undefined || value.authFlow === 'device')) {
    return value as Credentials
  }
  throw new Error('连接记录格式无效。')
}

/**
 * @description 换取或轮换包含续期权限的用户令牌。
 */
async function exchange(body: object, signal?: AbortSignal): Promise<Tokens> {
  return parseTokens(await request<OAuthTokenResponse>(TOKEN_URL, '获取飞书令牌', undefined, body, signal))
}

/**
 * @description 将飞书令牌响应转换为本机加密存储字段。
 */
function parseTokens(value: OAuthTokenResponse): Tokens {
  const expiresIn = Number(value.expires_in)
  const refreshExpiresIn = Number(value.refresh_token_expires_in ?? value.refresh_expires_in)
  if (typeof value.access_token !== 'string' || !value.access_token || !Number.isFinite(expiresIn) || expiresIn <= 0)
    throw new Error('飞书没有返回有效的用户令牌。')
  if (typeof value.refresh_token !== 'string' || !value.refresh_token || !Number.isFinite(refreshExpiresIn) || refreshExpiresIn <= 0)
    throw new Error('飞书没有返回续期凭证。请开通用户身份的 offline_access 权限并重新发布应用。')
  const now = Date.now()
  const scopes = typeof value.scope === 'string'
    ? value.scope.split(/\s+/)
    : undefined
  return {
    accessToken: value.access_token,
    refreshToken: value.refresh_token,
    expiresAt: now + expiresIn * 1000,
    refreshExpiresAt: now + refreshExpiresIn * 1000,
    ...(scopes && { canImportMarkdown: scopes.includes(FEISHU_DOCUMENT_WRITE_SCOPE) || scopes.includes('docx:document') }),
  }
}

/**
 * @description 提取连接状态中可交给渲染进程显示的字段。
 */
function publicConnection({ appId, name, canImportMarkdown }: Credentials): FeishuConnection {
  return { appId, name, canImportMarkdown: canImportMarkdown === true }
}

/**
 * @description 校验扫码绑定的飞书应用凭证。
 */
function parseApplicationCredentials(data: unknown): ApplicationCredentials {
  const value = data as Partial<ApplicationCredentials> | null
  if (typeof value?.appId === 'string' && /^cli_[a-z\d]+$/i.test(value.appId) && typeof value.appSecret === 'string' && value.appSecret)
    return { appId: value.appId, appSecret: value.appSecret }
  throw new Error('应用凭证格式无效。')
}

/**
 * @description 仅公开飞书确认页和授权进度。
 */
export function registrationStatus(core: Core): FeishuRegistrationStatus {
  return {
    hasApplication: Boolean(registeredApplication.loadRaw(core)),
    ...registrationLink,
  }
}

/**
 * @description 验证短期确认地址并交给连接界面。
 */
function presentRegistrationLink(step: 'create' | 'authorize', link: string, expiresAt: number, userCode?: string): void {
  const url = URL.parse(link)
  if (!url || url.protocol !== 'https:' || url.username || url.password || url.port
    || !/^(?:[a-z\d-]+\.)*feishu\.cn$/i.test(url.hostname)) {
    throw new Error('飞书返回了无效的确认链接。')
  }
  registrationLink = {
    step,
    url: url.href,
    expiresAt,
    userCode,
  }
}

/**
 * @description 在系统浏览器打开当前飞书确认页。
 */
export async function openRegistration(): Promise<void> {
  const { url, expiresAt } = registrationLink ?? {}
  if (!url || !expiresAt || expiresAt <= Date.now())
    throw new Error('飞书确认链接已失效，请返回设置重试。')
  try {
    await shell.openExternal(url)
  }
  catch {
    throw new Error('无法打开飞书确认页面。')
  }
}

/**
 * @description 读取已授权应用和账号，供设置及云文档页显示。
 */
export async function connectionStatus(core: Core): Promise<FeishuConnection | null> {
  const stored = await connection.read(core)
  if (!stored)
    return null
  return publicConnection(stored)
}

/**
 * @description 使用本机保存或扫码绑定的应用，在用户授权后加密保存连接。
 * @param core 当前应用核心状态。
 * @param useBrowser 是否使用本机应用通过浏览器授权；缺省时使用设备授权。
 */
export async function connect(core: Core, useBrowser = false): Promise<FeishuConnection> {
  if (connecting)
    throw new Error('飞书授权已在进行中。')
  if (connection.loadRaw(core))
    throw new Error('请先断开当前飞书连接。')
  const controller = new AbortController()
  connecting = controller
  const { signal } = controller
  try {
    if (!(await safeStorage.isAsyncEncryptionAvailable()))
      throw new Error('系统加密存储不可用，无法保存飞书凭证。')
    let credentialsForApp: ApplicationCredentials
    const rawApplication = registeredApplication.loadRaw(core)
    if (rawApplication) {
      credentialsForApp = await registeredApplication.decrypt(rawApplication)
    }
    else {
      if (useBrowser)
        throw new Error('本机没有已保存的飞书应用，请先绑定应用。')
      registrationLink = { step: 'create' }
      credentialsForApp = await registerApplication(signal, (url, expireIn) => {
        presentRegistrationLink('create', url, Date.now() + expireIn * 1000)
      })
      await registeredApplication.write(core, credentialsForApp, () => signal.throwIfAborted())
    }
    const { appId, appSecret } = credentialsForApp
    let tokens: Tokens
    if (useBrowser) {
      const { code, verifier, redirectUri } = await authorize(appId, signal)
      tokens = await exchange({
        grant_type: 'authorization_code',
        client_id: appId,
        client_secret: appSecret,
        redirect_uri: redirectUri,
        code,
        code_verifier: verifier,
      }, signal)
    }
    else {
      registrationLink = { step: 'authorize' }
      tokens = parseTokens(await authorizeDevice(appId, appSecret, signal, (url, expiresAt, userCode) => {
        presentRegistrationLink('authorize', url, expiresAt, userCode)
      }))
    }
    const user = await request<{ open_id?: string, name?: string }>(
      `${API}/authen/v1/user_info`,
      '读取飞书账号',
      tokens.accessToken,
      undefined,
      signal,
    )
    if (!user.open_id)
      throw new Error('飞书没有返回有效的账号信息。')
    const name = user.name || '飞书用户'
    const credentials: Credentials = {
      ...credentialsForApp,
      name,
      openId: user.open_id,
      authFlow: useBrowser ? undefined : 'device',
      ...tokens,
      canImportMarkdown: tokens.canImportMarkdown ?? true,
    }
    await connection.write(core, credentials, () => signal.throwIfAborted())
    return publicConnection(credentials)
  }
  catch (error) {
    if (signal.aborted)
      throw new CancelledError(useBrowser ? '已取消飞书授权。' : '已取消飞书连接。')
    throw error
  }
  finally {
    registrationLink = undefined
    connecting = undefined
  }
}

/**
 * @description 中止正在进行的授权。
 */
export function cancelConnect(): void {
  connecting?.abort()
}

/**
 * @description 释放当前授权的 SDK 客户端和查询缓存。
 */
function clearApiState(core: Core): void {
  apiClient = undefined
  driveLookups.delete(core)
}

/**
 * @description 退出飞书账号，可同时清除本机保存的应用凭证。
 * @param core 当前应用核心状态。
 * @param forgetApplication 是否同时删除扫码绑定的应用凭证。
 * @returns 退出后本机是否还有可复用的应用。
 */
export async function disconnect(core: Core, forgetApplication = false): Promise<boolean> {
  cancelConnect()
  const db = core.localHandle.raw
  if (forgetApplication) {
    db.transaction(() => {
      connection.clear(core)
      registeredApplication.clear(core)
    })()
    clearApiState(core)
    return false
  }

  const raw = connection.loadRaw(core)
  let encryptedApplication: string | undefined
  if (raw && !registeredApplication.loadRaw(core)) {
    const { authFlow, appId, appSecret } = await connection.decrypt(raw)
    if (authFlow === 'device')
      encryptedApplication = await registeredApplication.prepare({ appId, appSecret })
    const current = connection.loadRaw(core)
    if (!current) {
      clearApiState(core)
      return Boolean(registeredApplication.loadRaw(core))
    }
    if (current !== raw)
      throw new Error('飞书连接已更新，请重试退出。')
  }

  db.transaction(() => {
    if (encryptedApplication)
      registeredApplication.commit(core, encryptedApplication)
    connection.clear(core)
  })()
  clearApiState(core)
  return Boolean(registeredApplication.loadRaw(core))
}

const getCredentials = createTokenStore({
  setting: connection,
  missingMessage: '请先在设置中连接飞书。',
  expiredMessage: '飞书授权已过期，请断开后重新授权。',
  changedMessage: '飞书连接已断开或变更。',
  refresh: async (_core, current) => {
    const tokens = current.authFlow === 'device'
      ? parseTokens(await refreshDeviceToken(current.appId, current.appSecret, current.refreshToken))
      : await exchange({
          grant_type: 'refresh_token',
          client_id: current.appId,
          client_secret: current.appSecret,
          refresh_token: current.refreshToken,
        })
    return {
      ...current,
      ...tokens,
    }
  },
})

/**
 * @description 复用当前连接的 SDK 客户端，并为每次业务调用附加有效的用户令牌。
 * @remarks 导入正文前检查用户令牌的文档编辑权限。
 */
async function getApi(core: Core, requireDocumentWrite = false) {
  const { appId, appSecret, accessToken, openId, canImportMarkdown } = await getCredentials(core)
  if (requireDocumentWrite && !canImportMarkdown)
    throw new Error(`请在飞书开放平台开通并发布用户身份的「编辑新版文档」权限（${FEISHU_DOCUMENT_WRITE_SCOPE}），然后在 PaperBrain 中退出飞书账号并重新授权。`)
  let lookups = driveLookups.get(core)
  if (lookups?.accessToken !== accessToken) {
    lookups = { accessToken }
    driveLookups.set(core, lookups)
  }
  const pending = apiClient ??= createApiClient(appId, appSecret)
  try {
    const { client, withUserAccessToken } = await pending
    return {
      client,
      options: withUserAccessToken(accessToken),
      accessToken,
      appId,
      openId,
      lookups,
    }
  }
  catch {
    if (apiClient === pending)
      apiClient = undefined
    throw new Error('无法加载飞书 SDK。')
  }
}

/**
 * @description 查询根目录或指定文件夹的一页文件。
 */
export async function listFiles(core: Core, folder?: string, page?: string): Promise<FeishuFilePage> {
  const { client, options } = await getApi(core)
  const result = await sdkData('读取飞书文件夹', client.drive.v1.file.list({
    params: { page_size: 100, folder_token: folder, page_token: page },
  }, options))
  return {
    files: (result?.files ?? []).flatMap(file => file.token && file.type
      ? [
          {
            token: file.token,
            type: file.type,
            name: file.name ?? '',
            url: file.url,
          },
        ]
      : []),
    nextPage: result?.has_more ? result.next_page_token : undefined,
  }
}

/**
 * @description 在指定飞书文件夹中新建空白文档。
 */
export async function createDocument(core: Core, title: string, folder?: string): Promise<FeishuFile> {
  return createDocumentWithApi(await getApi(core), title, folder)
}

/**
 * @description 用已取得的飞书用户令牌新建空白文档。
 */
async function createDocumentWithApi({ client, options }: Awaited<ReturnType<typeof getApi>>, title: string, folder?: string): Promise<FeishuFile> {
  const result = await sdkData('新建飞书文档', client.docx.v1.document.create({
    data: { title, folder_token: folder },
  }, options))
  const document = result?.document
  if (!document?.document_id)
    throw new Error('飞书没有返回新文档标识。请刷新列表确认是否已创建。')
  return { token: document.document_id, name: document.title || title, type: 'docx' }
}

/**
 * @description 在飞书云空间的指定文件夹中新建空文件夹。
 * @param core 当前应用核心状态。
 * @param name 文件夹名称。
 * @param folder 父文件夹标识；缺省时创建到根目录。
 * @returns 新建的文件夹条目。
 */
export async function createFolder(core: Core, name: string, folder?: string): Promise<FeishuFile> {
  const { client, options } = await getApi(core)
  const created = await sdkData('新建飞书文件夹', client.drive.v1.file.createFolder({
    data: { name, folder_token: folder ?? '' },
  }, options))
  if (!created?.token)
    throw new Error('飞书没有返回新文件夹标识。请刷新列表确认是否已创建。')
  return {
    token: created.token,
    name,
    type: 'folder',
    url: created.url,
  }
}

/**
 * @description 读取当前用户云空间根文件夹标识。
 * @returns 飞书云空间根文件夹标识。
 */
function rootFolderToken(lookups: DriveLookups): Promise<string> {
  return lookups.rootFolder ??= request<{ token?: string, folder_token?: string }>(
    `${API}/drive/explorer/v2/root_folder/meta`,
    '读取飞书云空间根目录',
    lookups.accessToken,
  ).then((result) => {
    const token = result.token ?? result.folder_token
    if (typeof token !== 'string' || !token)
      throw new Error('飞书没有返回云空间根目录标识。')
    return token
  }).catch((error: unknown) => {
    lookups.rootFolder = undefined
    throw error
  })
}

/**
 * @description 在飞书云空间中重命名、复制、移动或删除文件。
 * @param core 当前应用核心状态。
 * @param token 文件标识。
 * @param type 飞书文件类型。
 * @param input 文件操作及其参数。
 * @returns 文件夹操作是否仍在飞书后台执行。
 */
export async function manageFile(core: Core, token: string, type: string, input: FeishuFileAction): Promise<FeishuFileActionResult> {
  const { client, options, accessToken, lookups } = await getApi(core)
  const path = {
    file_token: encodeURIComponent(token),
  }
  if (input.action === 'rename') {
    await request(`${API}/drive/v1/files/${path.file_token}?type=${encodeURIComponent(type)}`, '重命名飞书文件', accessToken, {
      new_title: input.name,
    }, undefined, 'PATCH')
    return { pending: false }
  }
  if (type !== 'shortcut' && !isFeishuMovableFileType(type)) {
    throw new Error('此飞书文件类型不支持该操作。')
  }
  if (input.action === 'delete') {
    const result = await sdkData('删除飞书文件', client.drive.v1.file.delete({
      path,
      params: { type },
    }, options))
    return {
      pending: Boolean(result?.task_id),
    }
  }
  if (type === 'shortcut')
    throw new Error('此飞书文件类型不支持该操作。')
  if (input.action === 'copy' && type === 'folder')
    throw new Error('飞书不支持复制文件夹。')
  const folderToken = input.folder ?? await rootFolderToken(lookups)
  if (input.action === 'copy' && type !== 'folder') {
    const result = await sdkData('复制飞书文件', client.drive.v1.file.copy({
      path,
      data: { type, name: input.name, folder_token: folderToken },
    }, options))
    return {
      pending: Boolean(result && 'task_id' in result && result.task_id),
    }
  }
  const result = await sdkData('移动飞书文件', client.drive.v1.file.move({
    path,
    data: { type, folder_token: folderToken },
  }, options))
  return {
    pending: Boolean(result?.task_id),
  }
}

/**
 * @description 获取飞书知识空间列表的一页结果。
 * @param core 当前应用核心状态。
 * @param page 飞书返回的分页标记。
 * @returns 当前页知识空间及后续分页标记。
 */
export async function listWikiSpaces(core: Core, page?: string): Promise<FeishuWikiSpacePage> {
  const { client, options } = await getApi(core)
  const result = await sdkData('读取飞书知识空间', client.wiki.v2.space.list({
    params: { page_size: 50, page_token: page },
  }, options))
  return {
    spaces: (result?.items ?? []).flatMap((item) => {
      const spaceId = typeof item.space_id === 'string'
        ? item.space_id
        : ''
      if (!spaceId)
        return []
      return [
        {
          spaceId,
          name: typeof item.name === 'string'
            ? item.name
            : '未命名知识空间',
          ...(typeof item.description === 'string'
            ? { description: item.description }
            : {}),
        },
      ]
    }),
    nextPage: result?.has_more ? result.page_token : undefined,
  }
}

/**
 * @description 获取指定飞书知识空间或节点下的一页子节点。
 * @param core 当前应用核心状态。
 * @param spaceId 知识空间标识。
 * @param parentNodeToken 父节点标识；缺省时读取空间根节点。
 * @param page 飞书返回的分页标记。
 * @returns 当前页知识库节点及后续分页标记。
 */
export async function listWikiNodes(core: Core, spaceId: string, parentNodeToken?: string, page?: string): Promise<FeishuWikiNodePage> {
  const { client, options } = await getApi(core)
  const result = await sdkData('读取飞书知识库节点', client.wiki.v2.spaceNode.list({
    path: {
      space_id: encodeURIComponent(spaceId),
    },
    params: { page_size: 50, parent_node_token: parentNodeToken, page_token: page },
  }, options))
  return {
    nodes: (result?.items ?? []).flatMap((item) => {
      const nodeToken = typeof item.node_token === 'string'
        ? item.node_token
        : ''
      const objectToken = typeof item.obj_token === 'string'
        ? item.obj_token
        : ''
      if (!nodeToken || !objectToken)
        return []
      const modifiedAt = Number(item.obj_edit_time)
      return [
        {
          nodeToken,
          objectToken,
          objectType: typeof item.obj_type === 'string'
            ? item.obj_type
            : '',
          title: typeof item.title === 'string' && item.title.trim()
            ? item.title
            : '未命名知识库节点',
          nodeType: typeof item.node_type === 'string'
            ? item.node_type
            : '',
          hasChild: item.has_child === true,
          ...(typeof item.parent_node_token === 'string'
            ? { parentNodeToken: item.parent_node_token }
            : {}),
          ...(Number.isFinite(modifiedAt) && modifiedAt > 0
            ? { modifiedAt }
            : {}),
        },
      ]
    }),
    nextPage: result?.has_more ? result.page_token : undefined,
  }
}

/**
 * @description 搜索当前用户可见的飞书文档。
 * @param core 当前应用核心状态。
 * @param query 搜索关键词。
 * @returns 可在当前文档组件中打开的搜索结果。
 */
export async function searchDocuments(core: Core, query: string): Promise<FeishuSearchPage> {
  const { accessToken } = await getCredentials(core)
  const result = await request<{
    docs_entities?: Array<{ docs_token?: string, docs_type?: string, title?: string }>
    total?: number
  }>(`${API}/suite/docs-api/search/object`, '搜索飞书文档', accessToken, {
    search_key: query,
    count: 50,
    offset: 0,
    docs_types: ['doc'],
  })
  return {
    files: (result.docs_entities ?? []).flatMap((item) => {
      if (!item.docs_token)
        return []
      return [
        {
          token: item.docs_token,
          name: item.title || '未命名文档',
          type: 'docx',
        },
      ]
    }),
    total: result.total ?? 0,
  }
}

/**
 * @description 将常用 Markdown 块转换为飞书新版文档块。
 * @param markdown Markdown 源文本。
 * @returns 飞书文档块数组。
 */
function markdownBlocks(markdown: string): Array<{ block_type: number }> {
  const output: Array<{ block_type: number } & Record<string, unknown>> = []
  let paragraph: string[] = []
  let code: string[] | undefined
  const inlineElements = (value: string) => {
    const elements: Array<Record<string, unknown>> = []
    const pattern = /\*\*(.+?)\*\*|__(.+?)__|~~(.+?)~~|`([^`]+)`|\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g
    let offset = 0
    for (const match of value.matchAll(pattern)) {
      const index = match.index ?? 0
      if (index > offset) {
        elements.push({
          text_run: {
            content: value.slice(offset, index),
          },
        })
      }
      const linkText = match[5]
      const style = match[1] || match[2]
        ? { bold: true }
        : match[3]
          ? { strikethrough: true }
          : match[4]
            ? { inline_code: true }
            : undefined
      elements.push({
        text_run: {
          content: linkText ?? match[1] ?? match[2] ?? match[3] ?? match[4] ?? '',
          ...(style || linkText
            ? {
                text_element_style: {
                  ...style,
                  ...(linkText
                    ? {
                        link: { url: match[6] },
                      }
                    : {}),
                },
              }
            : {}),
        },
      })
      offset = index + match[0].length
    }
    if (offset < value.length || elements.length === 0) {
      elements.push({
        text_run: {
          content: value.slice(offset),
        },
      })
    }
    return elements
  }
  const addTextBlock = (type: number, key: string, value: string) => {
    output.push({
      block_type: type,
      [key]: {
        elements: inlineElements(value),
      },
    })
  }
  const flushParagraph = () => {
    if (paragraph.length) {
      addTextBlock(2, 'text', paragraph.join('\n'))
      paragraph = []
    }
  }

  for (const line of markdown.replace(/\r\n?/g, '\n').split('\n')) {
    if (code) {
      if (/^\s*```/.test(line)) {
        const content = code.join('\n')
        output.push({
          block_type: 14,
          code: {
            elements: [
              {
                text_run: { content },
              },
            ],
          },
        })
        code = undefined
      }
      else {
        code.push(line)
      }
      continue
    }
    if (/^\s*```/.test(line)) {
      flushParagraph()
      code = []
      continue
    }
    if (!line.trim()) {
      flushParagraph()
      continue
    }
    const heading = /^(#{1,9})[ \t]+(\S.*)$/.exec(line)
    if (heading) {
      flushParagraph()
      addTextBlock(2 + heading[1].length, `heading${heading[1].length}`, heading[2])
      continue
    }
    const bullet = /^[ \t]*[-*+][ \t]+(\S.*)$/.exec(line)
    if (bullet) {
      flushParagraph()
      addTextBlock(12, 'bullet', bullet[1])
      continue
    }
    const ordered = /^[ \t]*\d+[.)][ \t]+(\S.*)$/.exec(line)
    if (ordered) {
      flushParagraph()
      addTextBlock(13, 'ordered', ordered[1])
      continue
    }
    paragraph.push(line)
  }
  if (code) {
    output.push({
      block_type: 14,
      code: {
        elements: [
          {
            text_run: {
              content: code.join('\n'),
            },
          },
        ],
      },
    })
  }
  flushParagraph()
  return output
}

/**
 * @description 飞书文档已创建但正文写入中断，保留已创建的文档供用户打开。
 */
export class FeishuMarkdownImportError extends Error {
  /**
   * @description 保存未完整导入的文档及错误原因。
   */
  constructor(readonly file: FeishuFile, cause: unknown) {
    const detail = cause instanceof Error
      ? cause.message
      : '请打开文档检查。'
    super(`文档已创建，但 Markdown 内容导入未完成：${detail}`, { cause })
  }
}

/**
 * @description 将 Markdown 文本创建为飞书新版文档并批量写入常用块。
 * @param core 当前应用核心状态。
 * @param title 新文档标题。
 * @param markdown Markdown 源文本。
 * @param folder 目标文件夹标识。
 * @returns 创建的飞书文档条目。
 * @remarks 文档按每批 50 个块写入；写入中断时已创建的文档会保留。
 */
export async function importMarkdown(core: Core, title: string, markdown: string, folder?: string): Promise<FeishuFile> {
  const blocks = markdownBlocks(markdown)
  if (!blocks.length)
    throw new Error('Markdown 文件没有可导入的内容。')
  const api = await getApi(core, true)
  const file = await createDocumentWithApi(api, title, folder)
  try {
    const { client, options } = api
    for (let index = 0; index < blocks.length; index += 50) {
      const token = encodeURIComponent(file.token)
      await sdkData('导入 Markdown 内容', client.docx.v1.documentBlockChildren.create({
        path: { document_id: token, block_id: token },
        data: {
          index: -1,
          children: blocks.slice(index, index + 50),
        },
      }, options))
    }
  }
  catch (error) {
    throw new FeishuMarkdownImportError(file, error)
  }
  return file
}

/**
 * @description 按服务端提供的有效时间复用当前用户的组件鉴权凭证。
 */
async function componentTicket(lookups: DriveLookups): Promise<string> {
  const now = Date.now()
  if (lookups.ticket && lookups.ticket.expiresAt > now)
    return lookups.ticket.value
  if (lookups.pendingTicket)
    return lookups.pendingTicket
  const pending = request<{ ticket?: string, expire_in?: number }>(
    `${API}/jssdk/ticket/get`,
    '获取飞书编辑器鉴权凭证',
    lookups.accessToken,
    {},
  ).then(({ ticket, expire_in: expiresIn }) => {
    if (typeof ticket !== 'string' || !ticket)
      throw new Error('飞书没有返回编辑器鉴权凭证。')
    if (typeof expiresIn === 'number' && Number.isFinite(expiresIn)) {
      // 预留签名生成和页面挂载的时间。
      const expiresAt = now + expiresIn * 1000 - 30_000
      if (expiresAt > Date.now())
        lookups.ticket = { value: ticket, expiresAt }
    }
    return ticket
  })
  lookups.pendingTicket = pending
  try {
    return await pending
  }
  finally {
    lookups.pendingTicket = undefined
  }
}

/**
 * @description 取得编辑器文档地址和与宿主页面绑定的用户签名。
 */
export async function componentAuth(core: Core, url: string, token: string, type: 'docx' | 'doc'): Promise<{
  auth: FeishuComponentAuth
  src: string
}> {
  const { client, options, appId, openId, lookups } = await getApi(core)
  const documentTypes: Array<'docx' | 'doc'> = type === 'docx'
    ? ['docx', 'doc']
    : ['doc', 'docx']
  let src: string | undefined
  let metadataError: unknown
  for (const documentType of documentTypes) {
    try {
      const result = await sdkData('读取飞书文档地址', client.drive.v1.meta.batchQuery({
        data: {
          request_docs: [
            { doc_token: token, doc_type: documentType },
          ],
          with_url: true,
        },
      }, options))
      src = result?.metas?.[0]?.url
      if (src)
        break
    }
    catch (error) {
      metadataError = error
    }
  }
  if (!src) {
    if (metadataError instanceof Error)
      throw metadataError
    throw new Error('飞书没有返回可打开的文档地址。请检查文档权限。')
  }
  if (!/^https:\/\/(?:[\w-]+\.)*(?:feishu\.cn|larkoffice\.com)\/(?:docx|docs)\//i.test(src))
    throw new Error('飞书没有返回可打开的文档地址。请检查文档权限。')
  const ticket = await componentTicket(lookups)
  const timestamp = Date.now()
  const nonceStr = randomBytes(16).toString('hex')
  const signature = createHash('sha1').update(`jsapi_ticket=${ticket}&noncestr=${nonceStr}&timestamp=${timestamp}&url=${url}`).digest('hex')
  return {
    auth: {
      appId,
      openId,
      url,
      timestamp,
      nonceStr,
      signature,
    },
    src,
  }
}
