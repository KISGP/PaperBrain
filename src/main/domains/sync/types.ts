import type { WebDavAuthType } from '@shared/sync'

/**
 * @description WebDAV 连接配置，密码只在主进程内部使用。
 */
export interface WebDavConnection {
  // WebDAV 集合地址。
  baseUrl: string
  // 集合内使用的相对目录。
  root: string
  // WebDAV 用户名。
  username: string
  // WebDAV 密码。
  password: string
  // Files SDK WebDAV 客户端认证方式。
  authType: WebDavAuthType
}

/**
 * @description 自备存储后端共享的文件操作面。
 */
export interface SyncFileBackend {
  // 上传单个对象。
  upload: (key: string, bytes: Uint8Array, contentType: string) => Promise<void>
  // 下载单个对象。
  download: (key: string) => Promise<Uint8Array>
  // 删除单个对象。
  delete: (key: string) => Promise<void>
  // 检查单个对象是否存在。
  exists: (key: string) => Promise<boolean>
  // 列举指定前缀下的对象。
  list: (
    prefix: string,
  ) => Promise<Array<{ key: string, size: number, etag?: string }>>
  // 读取 Files SDK 记录的传输用量。
  usage: () => { bytesUp: number, bytesDown: number, operations: number }
}
