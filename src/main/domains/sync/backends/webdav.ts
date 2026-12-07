import type { SyncFilesClient } from '@main/domains/sync/backends/files'
import type { SyncFileBackend, WebDavConnection } from '@main/domains/sync/types'
import { isSafeSyncKey, toSyncFileBackend } from '@main/domains/sync/backends/files'
import { WEBDAV_AUTH_OPTIONS } from '@shared/sync'

/**
 * @description WebDAV 客户端用于检查连接的原始接口。
 */
interface WebDavRawClient {
  customRequest: (
    path: string,
    options: { method: 'OPTIONS' },
  ) => Promise<{ status: number }>
  stat: (path: string) => Promise<{ type: string }>
}

/**
 * @description 校验 WebDAV 连接参数并创建带文件类型、键名和用量插件的 Files SDK 后端。
 * @param connection 用户配置的 WebDAV 地址、目录和凭据。
 * @returns 同步域使用的文件后端操作面。
 * @remarks Files SDK 的 WebDAV 适配器使用可选 peer `webdav`；运行时未安装时连接创建会失败。
 */
export async function createWebDavBackend(
  connection: WebDavConnection,
): Promise<SyncFileBackend> {
  const normalized = normalizeConnection(connection)
  const [{ createFiles }, { contentType }, { usage }, { validation }, { webdav }]
    = await Promise.all([
      import('files-sdk'),
      import('files-sdk/content-type'),
      import('files-sdk/usage'),
      import('files-sdk/validation'),
      import('files-sdk/webdav'),
    ])
  const files = createFiles({
    // 单次请求上限：半开网络不得让整轮同步永久挂起
    timeout: 300_000,
    adapter: webdav({
      baseUrl: normalized.baseUrl,
      root: normalized.root,
      username: normalized.username,
      password: normalized.password,
      authType: normalized.authType,
    }),
    plugins: [
      usage(),
      contentType(),
      validation({ key: isSafeSyncKey }),
    ] as const,
  }) as unknown as SyncFilesClient

  return toSyncFileBackend(files)
}

/**
 * @description 使用 OPTIONS 和 PROPFIND 检查 WebDAV 服务器及目标目录是否可访问。
 * @param connection 用户配置的 WebDAV 地址、目录和凭据。
 * @remarks 检查不创建目录或文件，也不验证目标目录的写入权限。
 */
export async function checkWebDavConnection(
  connection: WebDavConnection,
): Promise<void> {
  const normalized = normalizeConnection(connection)
  const { webdav } = await import('files-sdk/webdav')
  const adapter = webdav({
    baseUrl: normalized.baseUrl,
    root: normalized.root,
    username: normalized.username,
    password: normalized.password,
    authType: normalized.authType,
  })
  const raw = adapter.raw as unknown as WebDavRawClient
  const remotePath = joinRemotePath(normalized.root, '')
  const options = await raw.customRequest(remotePath, { method: 'OPTIONS' })
  if (options.status < 200 || options.status >= 300) {
    throw new Error(`WebDAV OPTIONS 检查失败: HTTP ${options.status}`)
  }

  const target = await raw.stat(remotePath)
  if (target.type !== 'directory') {
    throw new Error('WebDAV 目标路径不是目录')
  }
}

/**
 * @description 校验并规整 WebDAV 地址、目录和凭据。
 * @param connection 原始 WebDAV 配置。
 * @returns 规整后的连接配置。
 * @remarks 仅允许 HTTP(S) 地址且地址不得内嵌 userinfo；目录不得包含路径穿越、反斜线或空路径段。
 */
function normalizeConnection(connection: WebDavConnection): WebDavConnection {
  let url: URL
  try {
    url = new URL(connection.baseUrl)
  }
  catch {
    throw new Error('WebDAV 地址格式无效')
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new Error('WebDAV 地址必须使用 HTTP 或 HTTPS')
  }
  // 凭据必须走独立字段与 safeStorage；地址内嵌 userinfo 会随目标设置明文落库并进日志
  if (url.username || url.password) {
    throw new Error('WebDAV 地址不能包含用户名或密码，请使用独立凭据字段')
  }
  if (!connection.username.trim() || !connection.password) {
    throw new Error('WebDAV 用户名和密码不能为空')
  }
  if (
    !WEBDAV_AUTH_OPTIONS.some(option => option.value === connection.authType)
  ) {
    throw new Error('WebDAV 认证方式无效')
  }

  const root = connection.root.replace(/^\/+|\/+$/gu, '')
  if (
    root.includes('\\')
    || root
      .split('/')
      .some(segment => !segment || segment === '.' || segment === '..')
  ) {
    throw new Error('WebDAV 远端目录包含无效路径段')
  }
  return {
    ...connection,
    baseUrl: url.toString().replace(/\/$/u, ''),
    root,
    username: connection.username.trim(),
  }
}

/**
 * @description 将远端目录和相对对象键合成为 WebDAV 客户端路径。
 * @param root 用户配置的远端目录。
 * @param key 相对远端目录的对象键。
 * @returns 带前导斜线的远端路径。
 */
function joinRemotePath(root: string, key: string): string {
  return `/${[root, key].filter(Boolean).join('/')}`
}
