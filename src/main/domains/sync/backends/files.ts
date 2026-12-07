import { type SyncFileBackend } from '@main/domains/sync/types'
import { type Adapter } from 'files-sdk'

/**
 * @description Files SDK 客户端中同步域使用的文件操作及用量方法。
 */
export interface SyncFilesClient {
  upload: (
    key: string,
    bytes: Uint8Array,
    options: { contentType: string },
  ) => Promise<unknown>
  download: (key: string) => Promise<{ arrayBuffer: () => Promise<ArrayBuffer> }>
  delete: (key: string) => Promise<void>
  exists: (key: string) => Promise<boolean>
  listAll: (options: { prefix: string }) => AsyncGenerator<{
    key: string
    size: number
    etag?: string
  }>
  usage: () => { bytesUp: number, bytesDown: number, operations: number }
}

/**
 * @description 将 Files SDK 客户端映射为同步引擎文件操作面。
 * @param files 已配置插件和远端前缀的 Files SDK 客户端。
 * @returns 同步引擎使用的文件后端。
 */
export function toSyncFileBackend(files: SyncFilesClient): SyncFileBackend {
  return {
    async upload(key, bytes, contentType) {
      await files.upload(key, bytes, { contentType })
    },
    async download(key) {
      const file = await files.download(key)
      return new Uint8Array(await file.arrayBuffer())
    },
    delete: key => files.delete(key),
    exists: key => files.exists(key),
    async list(prefix) {
      const items: Array<{ key: string, size: number, etag?: string }> = []
      for await (const item of files.listAll({ prefix })) {
        items.push({
          key: item.key,
          size: item.size,
          ...(item.etag
            ? { etag: item.etag }
            : {}),
        })
      }
      return items
    },
    usage: () => files.usage(),
  }
}

/**
 * @description 检查同步对象键是否由安全的相对路径段组成。
 * @param key 待检查的对象键。
 * @returns 对象键安全时为 true。
 */
export function isSafeSyncKey(key: string): boolean {
  return (
    key.length > 0
    && !key.startsWith('/')
    && !key.includes('\\')
    && !key.includes('\0')
    && key
      .split('/')
      .every(
        segment => segment.length > 0 && segment !== '.' && segment !== '..',
      )
  )
}

/**
 * @description 组装对象存储后端共用的 Files SDK 客户端:请求超时、远端前缀与共享插件集中在此。
 * @param adapter 调用方构造的存储适配器(S3 fetch / R2 等)。
 * @param prefix 规整后的远端前缀。
 * @returns 已配置的 Files SDK 客户端。
 */
export async function createCloudFiles(adapter: Adapter, prefix: string): Promise<SyncFilesClient> {
  const [{ createFiles }, { compression }, { contentType }, { usage }, { validation }]
    = await Promise.all([
      import('files-sdk'),
      import('files-sdk/compression'),
      import('files-sdk/content-type'),
      import('files-sdk/usage'),
      import('files-sdk/validation'),
    ])
  return createFiles({
    // 单次请求上限:半开网络不得让整轮同步永久挂起
    timeout: 300_000,
    adapter,
    prefix,
    plugins: [
      contentType(),
      validation({ key: isSafeSyncKey }),
      compression(),
      usage(),
    ] as const,
  })
}

/**
 * @description 规范化桶内前缀并拒绝路径穿越。
 * @param value 用户输入的桶内前缀。
 * @returns 不含首尾斜线的前缀；空值表示桶根目录。
 */
export function normalizeSyncPrefix(value: string): string {
  if (typeof value !== 'string')
    throw new TypeError('远端前缀格式无效')
  const prefix = value.trim().replace(/^\/+|\/+$/gu, '')
  if (prefix && !isSafeSyncKey(prefix))
    throw new Error('远端前缀包含无效路径段')
  return prefix
}

/**
 * @description 校验 HTTP(S) 对象存储端点并返回其 origin。
 * @param value 用户输入的对象存储端点。
 * @param label 用于错误提示的后端名称。
 * @returns 规整后的端点 origin。
 */
export function normalizeStorageEndpoint(value: string, label: string): string {
  let url: URL
  try {
    url = new URL(value.trim())
  }
  catch {
    throw new Error(`${label}端点格式无效`)
  }
  if (
    (url.protocol !== 'https:' && url.protocol !== 'http:')
    || url.username
    || url.password
    || url.pathname !== '/'
    || url.search
    || url.hash
  ) {
    throw new Error(`${label}端点必须是无路径的 HTTP 或 HTTPS 地址`)
  }
  return url.origin
}

/**
 * @description 只读取远端对象列表以检查桶与凭据是否可访问。
 * @param files 已配置的 Files SDK 客户端。
 * @remarks 检查不写入对象，桶写入权限由实际同步验证。
 */
export async function checkStorageListAccess(
  files: SyncFilesClient,
): Promise<void> {
  // 只取一条的列表调用:拉取首个条目即证明桶与凭据可访问
  const iterator = files.listAll({ prefix: 'manifests/' })
  await iterator.next()
}
