import type { SyncFilesClient } from '@main/domains/sync/backends/files'
import type { SyncFileBackend } from '@main/domains/sync/types'
import type { R2ConnectionInput } from '@shared/sync'
import {
  checkStorageListAccess,
  createCloudFiles,
  normalizeStorageEndpoint,
  normalizeSyncPrefix,
  toSyncFileBackend,
} from '@main/domains/sync/backends/files'

/**
 * @description 创建使用 Files SDK R2 fetch 适配器的同步文件后端。
 * @param connection 用户保存的 R2 桶、账号、前缀和凭据。
 * @returns 同步引擎使用的文件后端。
 */
export async function createR2Backend(
  connection: R2ConnectionInput,
): Promise<SyncFileBackend> {
  const files = await createR2Files(connection)
  return toSyncFileBackend(files)
}

/**
 * @description 只读检查 R2 桶与凭据是否可访问。
 * @param connection 用户输入的 R2 连接信息。
 * @remarks 检查不创建对象，也不验证桶写入权限。
 */
export async function checkR2Connection(
  connection: R2ConnectionInput,
): Promise<void> {
  await checkStorageListAccess(await createR2Files(connection))
}

/**
 * @description 校验 R2 配置并创建包含共享同步插件的 Files SDK 客户端。
 * @param connection 用户输入或设备设置中的 R2 连接信息。
 * @returns 已限定远端前缀的 Files SDK 客户端。
 */
async function createR2Files(
  connection: R2ConnectionInput,
): Promise<SyncFilesClient> {
  const bucket = connection.bucket.trim()
  const accountId = connection.accountId.trim()
  const endpoint = connection.endpoint.trim()
    ? normalizeStorageEndpoint(connection.endpoint, 'R2')
    : undefined
  const accessKeyId = connection.accessKeyId.trim()
  if (
    !bucket
    || (!accountId && !endpoint)
    || !accessKeyId
    || !connection.secretAccessKey
  ) {
    throw new Error('R2 桶、账号或端点及访问凭据不能为空')
  }
  if (accountId && !/^[a-f0-9]{32}$/iu.test(accountId)) {
    throw new Error('Cloudflare 账号 ID 格式无效')
  }
  const prefix = normalizeSyncPrefix(connection.prefix)
  const { r2 } = await import('files-sdk/r2')
  return createCloudFiles(r2({
    bucket,
    ...(accountId
      ? { accountId }
      : {}),
    ...(endpoint
      ? { endpoint }
      : {}),
    accessKeyId,
    secretAccessKey: connection.secretAccessKey,
    client: 'fetch',
  }), prefix)
}
