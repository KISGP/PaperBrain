import type { SyncFilesClient } from '@main/domains/sync/backends/files'
import type { SyncFileBackend } from '@main/domains/sync/types'
import type { S3ConnectionInput } from '@shared/sync'
import {
  checkStorageListAccess,
  createCloudFiles,
  normalizeStorageEndpoint,
  normalizeSyncPrefix,
  toSyncFileBackend,
} from '@main/domains/sync/backends/files'

/**
 * @description 创建使用 Files SDK S3 fetch 适配器的同步文件后端。
 * @param connection 用户保存的 S3 桶、区域、前缀和凭据。
 * @returns 同步引擎使用的文件后端。
 */
export async function createS3Backend(
  connection: S3ConnectionInput,
): Promise<SyncFileBackend> {
  const files = await createS3Files(connection)
  return toSyncFileBackend(files)
}

/**
 * @description 只读检查 S3 桶与凭据是否可访问。
 * @param connection 用户输入的 S3 连接信息。
 * @remarks 检查不创建对象，也不验证桶写入权限。
 */
export async function checkS3Connection(
  connection: S3ConnectionInput,
): Promise<void> {
  await checkStorageListAccess(await createS3Files(connection))
}

/**
 * @description 校验 S3 配置并创建包含共享同步插件的 Files SDK 客户端。
 * @param connection 用户输入或设备设置中的 S3 连接信息。
 * @returns 已限定远端前缀的 Files SDK 客户端。
 */
async function createS3Files(
  connection: S3ConnectionInput,
): Promise<SyncFilesClient> {
  const bucket = connection.bucket.trim()
  const region = connection.region.trim()
  const accessKeyId = connection.accessKeyId.trim()
  if (!bucket || !region || !accessKeyId || !connection.secretAccessKey) {
    throw new Error('S3 桶、区域和访问凭据不能为空')
  }
  if (!/^[a-z]{2}(?:-[a-z0-9]+)*-\d$/u.test(region)) {
    throw new Error('AWS 区域格式无效')
  }
  const endpoint = connection.endpoint.trim()
    ? normalizeStorageEndpoint(connection.endpoint, 'S3')
    : awsEndpoint(region)
  const prefix = normalizeSyncPrefix(connection.prefix)
  const { s3Fetch } = await import('files-sdk/s3-fetch')
  return createCloudFiles(s3Fetch({
    bucket,
    endpoint,
    region,
    accessKeyId,
    secretAccessKey: connection.secretAccessKey,
    ...(connection.sessionToken
      ? { sessionToken: connection.sessionToken }
      : {}),
    forcePathStyle: connection.forcePathStyle,
  }), prefix)
}

/**
 * @description 根据 AWS 区域构造标准 S3 服务端点。
 * @param region AWS 区域标识。
 * @returns 区域对应的 S3 API 地址。
 */
function awsEndpoint(region: string): string {
  const domain = region.startsWith('cn-')
    ? 'amazonaws.com.cn'
    : 'amazonaws.com'
  return `https://s3.${region}.${domain}`
}
