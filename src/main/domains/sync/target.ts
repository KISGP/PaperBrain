import { randomUUID } from 'node:crypto'
import { normalizeStorageEndpoint, normalizeSyncPrefix } from '@main/domains/sync/backends/files'
import { checkR2Connection, createR2Backend } from '@main/domains/sync/backends/r2'
import { checkS3Connection, createS3Backend } from '@main/domains/sync/backends/s3'
import { checkWebDavConnection, createWebDavBackend } from '@main/domains/sync/backends/webdav'
import { errorMessage } from '@main/domains/sync/engine/codec'
import { type WebDavConnection } from '@main/domains/sync/types'
import { type Core } from '@main/infra/core'
import { settings } from '@main/infra/db/drizzle'
import { isRecord } from '@main/infra/records'
import { decryptSecureText, encryptSecureText } from '@main/infra/secureSettings'
import {
  type R2ConnectionInput,
  type R2TargetSummary,
  type S3ConnectionInput,
  type S3TargetSummary,
  type SyncTargetSummary,
  WEBDAV_AUTH_OPTIONS,
  type WebDavAuthType,
  type WebDavConnectionInput,
  type WebDavTargetSummary,
} from '@shared/sync'
import { eq } from 'drizzle-orm'
import { safeStorage } from 'electron'
import log from 'electron-log/main'
import { isSyncRunning } from './lock'
import { readSchedule, writeSchedule } from './schedule'

const syncLog = log.scope('sync')
const TARGET_KEY = 'sync-target'
const ENABLED_KEY = 'sync-enabled'

/**
 * @description 主进程本地保存的 WebDAV 目标，密码使用系统凭据存储加密。
 */
interface StoredWebDavTarget {
  targetId: string
  kind: 'webdav'
  baseUrl: string
  root: string
  username: string
  authType: WebDavAuthType
  encryptedPassword: string
}

/**
 * @description 主进程本地保存的 S3 目标，访问凭据使用系统凭据存储加密。
 */
interface StoredS3Target {
  targetId: string
  kind: 's3'
  bucket: string
  region: string
  endpoint: string
  forcePathStyle: boolean
  prefix: string
  encryptedAccessKeyId: string
  encryptedSecretAccessKey: string
  encryptedSessionToken: string
}

/**
 * @description 主进程本地保存的 R2 目标，访问凭据使用系统凭据存储加密。
 */
interface StoredR2Target {
  targetId: string
  kind: 'r2'
  bucket: string
  accountId: string
  endpoint: string
  prefix: string
  encryptedAccessKeyId: string
  encryptedSecretAccessKey: string
}

/**
 * @description 主进程本地保存的自备存储目标。
 */
export type StoredSyncTarget = StoredWebDavTarget | StoredS3Target | StoredR2Target

/**
 * @description 检查 WebDAV 服务器和目标目录可访问后保存为当前同步目标。
 * @param core 本机数据库上下文。
 * @param input 用户提交的 WebDAV 地址、目录和凭据。
 * @returns 通过可访问性检查后保存的目标摘要。
 * @remarks 凭据仅写入 local.sqlite，并通过 Electron safeStorage 加密；目录写入权限由首次实际同步验证。
 */
export async function configureWebDav(
  core: Core,
  input: WebDavConnectionInput,
): Promise<WebDavTargetSummary> {
  if (isSyncRunning())
    throw new Error('同步进行中，暂时不能切换同步目标')
  const previous = readTarget(core)
  const existing = previous?.kind === 'webdav'
    ? previous
    : null
  const sameLocation
    = existing?.baseUrl === input.baseUrl.trim().replace(/\/$/u, '')
      && existing.root === normalizeRoot(input.root)
      && existing.username === input.username.trim()
      && existing.authType === input.authType
  const password
    = input.password
      || (sameLocation && existing
        ? await decryptPassword(existing)
        : '')
  if (!password)
    throw new Error('请输入 WebDAV 密码')
  await assertCredentialEncryption('WebDAV 密码')

  const connection: WebDavConnection = {
    baseUrl: input.baseUrl,
    root: input.root,
    username: input.username,
    password,
    authType: input.authType,
  }
  await checkWebDavConnection(connection)
  const summary = new URL(input.baseUrl)
  summary.username = ''
  summary.password = ''
  const summaryUrl = summary.toString().replace(/\/$/u, '')
  const stored: StoredWebDavTarget = {
    targetId: sameLocation && existing
      ? existing.targetId
      : randomUUID(),
    kind: 'webdav',
    baseUrl: summaryUrl,
    root: normalizeRoot(input.root),
    username: input.username.trim(),
    authType: input.authType,
    encryptedPassword: await encryptSecureText(password),
  }
  saveTarget(core, stored)
  syncLog.info(`WebDAV 目标目录可访问: ${stored.baseUrl}/${stored.root}`)
  return (await toSummary(stored)) as WebDavTargetSummary
}

/**
 * @description 检查 S3 桶可访问后保存当前自备存储目标。
 * @param core 本机数据库上下文。
 * @param input 用户提交的 S3 区域、桶、前缀和凭据。
 * @returns 通过只读可访问性检查后保存的目标摘要。
 * @remarks 凭据使用 Electron safeStorage 加密；桶写入权限由实际同步验证。
 */
export async function configureS3(
  core: Core,
  input: S3ConnectionInput,
): Promise<S3TargetSummary> {
  if (isSyncRunning())
    throw new Error('同步进行中，暂时不能切换同步目标')
  if (!input || typeof input !== 'object')
    throw new Error('S3 配置格式无效')
  const bucket = requiredString(input.bucket, 'S3 桶').trim()
  const region = requiredString(input.region, 'S3 区域').trim()
  const endpointInput = requiredString(input.endpoint, 'S3 端点').trim()
  const endpoint = endpointInput
    ? normalizeStorageEndpoint(endpointInput, 'S3')
    : ''
  const prefix = normalizeSyncPrefix(requiredString(input.prefix, 'S3 前缀'))
  if (typeof input.forcePathStyle !== 'boolean')
    throw new TypeError('S3 寻址方式格式无效')
  const previous = readTarget(core)
  const existing = previous?.kind === 's3'
    ? previous
    : null
  const sameLocation = Boolean(
    existing
    && existing.bucket === bucket
    && existing.region === region
    && existing.endpoint === endpoint
    && existing.prefix === prefix,
  )
  const accessKeyId
    = requiredString(input.accessKeyId, 'S3 访问密钥 ID').trim()
      || (sameLocation && existing
        ? await decryptCredential(existing.encryptedAccessKeyId, 'S3 访问密钥 ID')
        : '')
  const secretAccessKey
    = requiredString(input.secretAccessKey, 'S3 秘密访问密钥')
      || (sameLocation && existing
        ? await decryptCredential(existing.encryptedSecretAccessKey, 'S3 秘密访问密钥')
        : '')
  const sessionToken
    = requiredString(input.sessionToken, 'S3 会话令牌')
      || (sameLocation && existing
        ? await decryptCredential(existing.encryptedSessionToken, 'S3 会话令牌')
        : '')
  if (!bucket || !region || !accessKeyId || !secretAccessKey) {
    throw new Error('请输入 S3 桶、区域和访问凭据')
  }
  await assertCredentialEncryption('S3 凭据')
  const connection: S3ConnectionInput = {
    bucket,
    region,
    endpoint,
    forcePathStyle: input.forcePathStyle,
    prefix,
    accessKeyId,
    secretAccessKey,
    sessionToken,
  }
  await checkS3Connection(connection)
  const stored: StoredS3Target = {
    targetId: sameLocation && existing
      ? existing.targetId
      : randomUUID(),
    kind: 's3',
    bucket,
    region,
    endpoint,
    forcePathStyle: input.forcePathStyle,
    prefix,
    encryptedAccessKeyId: await encryptSecureText(accessKeyId),
    encryptedSecretAccessKey: await encryptSecureText(secretAccessKey),
    encryptedSessionToken: await encryptSecureText(sessionToken),
  }
  saveTarget(core, stored)
  syncLog.info(`S3 目标可访问: ${bucket}/${prefix}`)
  return (await toSummary(stored)) as S3TargetSummary
}

/**
 * @description 检查 R2 桶可访问后保存当前自备存储目标。
 * @param core 本机数据库上下文。
 * @param input 用户提交的 R2 账号或端点、桶、前缀和凭据。
 * @returns 通过只读可访问性检查后保存的目标摘要。
 * @remarks 凭据使用 Electron safeStorage 加密；桶写入权限由实际同步验证。
 */
export async function configureR2(
  core: Core,
  input: R2ConnectionInput,
): Promise<R2TargetSummary> {
  if (isSyncRunning())
    throw new Error('同步进行中，暂时不能切换同步目标')
  if (!input || typeof input !== 'object')
    throw new Error('R2 配置格式无效')
  const bucket = requiredString(input.bucket, 'R2 桶').trim()
  const accountId = requiredString(input.accountId, 'R2 账号 ID').trim()
  const endpointInput = requiredString(input.endpoint, 'R2 端点').trim()
  const endpoint = endpointInput
    ? normalizeStorageEndpoint(endpointInput, 'R2')
    : ''
  const prefix = normalizeSyncPrefix(requiredString(input.prefix, 'R2 前缀'))
  const previous = readTarget(core)
  const existing = previous?.kind === 'r2'
    ? previous
    : null
  const sameLocation = Boolean(
    existing
    && existing.bucket === bucket
    && existing.accountId === accountId
    && existing.endpoint === endpoint
    && existing.prefix === prefix,
  )
  const accessKeyId
    = requiredString(input.accessKeyId, 'R2 访问密钥 ID').trim()
      || (sameLocation && existing
        ? await decryptCredential(existing.encryptedAccessKeyId, 'R2 访问密钥 ID')
        : '')
  const secretAccessKey
    = requiredString(input.secretAccessKey, 'R2 秘密访问密钥')
      || (sameLocation && existing
        ? await decryptCredential(existing.encryptedSecretAccessKey, 'R2 秘密访问密钥')
        : '')
  if (!bucket || (!accountId && !endpoint) || !accessKeyId || !secretAccessKey) {
    throw new Error('请输入 R2 桶、账号 ID 或端点及访问凭据')
  }
  await assertCredentialEncryption('R2 凭据')
  const connection: R2ConnectionInput = {
    bucket,
    accountId,
    endpoint,
    prefix,
    accessKeyId,
    secretAccessKey,
  }
  await checkR2Connection(connection)
  const stored: StoredR2Target = {
    targetId: sameLocation && existing
      ? existing.targetId
      : randomUUID(),
    kind: 'r2',
    bucket,
    accountId,
    endpoint,
    prefix,
    encryptedAccessKeyId: await encryptSecureText(accessKeyId),
    encryptedSecretAccessKey: await encryptSecureText(secretAccessKey),
  }
  saveTarget(core, stored)
  syncLog.info(`R2 目标可访问: ${bucket}/${prefix}`)
  return (await toSummary(stored)) as R2TargetSummary
}

/**
 * @description 创建当前目标对应的 Files SDK 文件后端。
 * @param target 本机持久化的同步目标。
 * @returns 同步引擎使用的文件后端。
 */
export async function createBackend(target: StoredSyncTarget) {
  const summary = await toSummary(target)
  switch (summary.kind) {
    case 'webdav':
      return createWebDavBackend(summary)
    case 's3':
      return createS3Backend(summary)
    case 'r2':
      return createR2Backend(summary)
  }
}

/**
 * @description 写入当前目标、启用同步并重新计算自动同步计时。
 * @param core 本机数据库上下文。
 * @param target 已检查并加密凭据的目标配置。
 */
function saveTarget(core: Core, target: StoredSyncTarget): void {
  writeTarget(core, target)
  writeSyncEnabled(core, true)
  const schedule = readSchedule(core)
  if (schedule.targetId === target.targetId && schedule.nextSyncAt !== null)
    return
  writeSchedule(core, {
    ...schedule,
    targetId: target.targetId,
    nextSyncAt: Date.now() + schedule.intervalMinutes * 60_000,
    lastSyncAt: null,
    lastSyncError: null,
  })
}

/**
 * @description 读取本机自备存储同步启用状态，未保存时按目标是否存在默认启用。
 * @param core 本机数据库上下文。
 * @param target 当前保存的同步目标。
 * @returns 已配置且启用同步时返回 true。
 */
export function readSyncEnabled(core: Core, target: StoredSyncTarget | null): boolean {
  if (!target)
    return false
  const row = core.localHandle.db
    .select({ value: settings.value })
    .from(settings)
    .where(eq(settings.key, ENABLED_KEY))
    .get()
  if (!row)
    return true
  if (row.value === 'true')
    return true
  if (row.value === 'false')
    return false
  syncLog.error('本机同步启用状态无效，已按关闭处理')
  return false
}

/**
 * @description 保存本机自备存储同步启用状态。
 * @param core 本机数据库上下文。
 * @param enabled 同步是否启用。
 */
export function writeSyncEnabled(core: Core, enabled: boolean): void {
  const value = String(enabled)
  core.localHandle.db
    .insert(settings)
    .values({ key: ENABLED_KEY, value })
    .onConflictDoUpdate({
      target: settings.key,
      set: { value },
    })
    .run()
}

/**
 * @description 读取同步目标设置行，并将损坏数据降级为空目标。
 * @param core 本机数据库上下文。
 * @returns 经结构检查的目标；无效或缺失时返回 null。
 */
export function readTarget(core: Core): StoredSyncTarget | null {
  const row = core.localHandle.db
    .select({ value: settings.value })
    .from(settings)
    .where(eq(settings.key, TARGET_KEY))
    .get()
  if (!row?.value)
    return null
  try {
    const value: unknown = JSON.parse(row.value)
    if (!isRecord(value) || typeof value.targetId !== 'string') {
      throw new Error('同步目标字段不完整')
    }
    if (
      value.kind === 'webdav'
      && typeof value.baseUrl === 'string'
      && typeof value.root === 'string'
      && typeof value.username === 'string'
      && typeof value.encryptedPassword === 'string'
      && WEBDAV_AUTH_OPTIONS.some(option => option.value === value.authType)
    ) {
      return value as unknown as StoredWebDavTarget
    }
    if (
      value.kind === 's3'
      && typeof value.bucket === 'string'
      && typeof value.region === 'string'
      && typeof value.endpoint === 'string'
      && typeof value.forcePathStyle === 'boolean'
      && typeof value.prefix === 'string'
      && typeof value.encryptedAccessKeyId === 'string'
      && typeof value.encryptedSecretAccessKey === 'string'
      && typeof value.encryptedSessionToken === 'string'
    ) {
      return value as unknown as StoredS3Target
    }
    if (
      value.kind === 'r2'
      && typeof value.bucket === 'string'
      && typeof value.accountId === 'string'
      && typeof value.endpoint === 'string'
      && typeof value.prefix === 'string'
      && typeof value.encryptedAccessKeyId === 'string'
      && typeof value.encryptedSecretAccessKey === 'string'
    ) {
      return value as unknown as StoredR2Target
    }
    throw new Error('同步目标字段不完整')
  }
  catch (error) {
    syncLog.error(`本机同步目标配置损坏，已忽略: ${errorMessage(error)}`)
    return null
  }
}

/**
 * @description 将同步目标写入设备域设置行。
 * @param core 本机数据库上下文。
 * @param target 目标配置及加密凭据。
 */
function writeTarget(core: Core, target: StoredSyncTarget): void {
  core.localHandle.db
    .insert(settings)
    .values({
      key: TARGET_KEY,
      value: JSON.stringify(target),
    })
    .onConflictDoUpdate({
      target: settings.key,
      set: {
        value: JSON.stringify(target),
      },
    })
    .run()
}

/**
 * @description 检查系统凭据加密是否可用于保存连接信息。
 * @param label 连接凭据的名称。
 * @returns 加密可用时完成；不可用时抛出错误。
 */
async function assertCredentialEncryption(label: string): Promise<void> {
  if (!(await safeStorage.isAsyncEncryptionAvailable())) {
    throw new Error(`系统凭据加密不可用，无法安全保存${label}`)
  }
}

/**
 * @description 解密设备设置中的连接凭据。
 * @param value Base64 编码的加密凭据。
 * @param label 凭据名称，用于记录和错误提示。
 * @returns 可供 Files SDK 使用的凭据。
 */
async function decryptCredential(value: string, label: string): Promise<string> {
  await assertCredentialEncryption(label)
  try {
    const decrypted = await decryptSecureText(value)
    return decrypted.result
  }
  catch (error) {
    syncLog.error(`${label}解密失败: ${errorMessage(error)}`)
    throw new Error(`${label}无法解密，请重新配置同步连接`)
  }
}

/** 联合形态各凭据字段名(按 kind 只有子集存在)。 */
const CREDENTIAL_FIELDS = [
  'encryptedPassword',
  'encryptedAccessKeyId',
  'encryptedSecretAccessKey',
  'encryptedSessionToken',
] as const

/**
 * @description 检查已存目标的凭据加密档位,过期项用当前档位重新加密并回写。
 * @param core 本机数据库上下文。
 * @param target 已保存的同步目标。
 * @remarks 系统密钥轮换后 safeStorage 要求重加密;无过期项时不落库。
 */
export async function reencryptStoredTargetCredentials(core: Core, target: StoredSyncTarget): Promise<void> {
  let next: StoredSyncTarget | null = null
  for (const field of CREDENTIAL_FIELDS) {
    const value = (target as unknown as Record<string, unknown>)[field]
    if (typeof value !== 'string' || !value)
      continue
    const decrypted = await decryptSecureText(value)
    if (!decrypted.shouldReEncrypt)
      continue
    const reEncrypted = await safeStorage.encryptStringAsync(decrypted.result)
    if (!next)
      next = { ...target }
    ;(next as unknown as Record<string, unknown>)[field] = reEncrypted.toString('base64')
  }
  if (next)
    saveTarget(core, next)
}

/**
 * @description 解密 WebDAV 密码。
 * @param target 已保存的 WebDAV 配置。
 * @returns 可供 Files SDK 适配器使用的密码。
 */
async function decryptPassword(target: StoredWebDavTarget): Promise<string> {
  return decryptCredential(target.encryptedPassword, 'WebDAV 密码')
}

/**
 * @description 校验 IPC 提交的字符串字段。
 * @param value 待检查的字段值。
 * @param label 字段名称。
 * @returns 通过类型检查的字符串。
 */
function requiredString(value: unknown, label: string): string {
  if (typeof value !== 'string')
    throw new TypeError(`${label}格式无效`)
  return value
}

/**
 * @description 删除 WebDAV 远端目录首尾斜线，统一目标位置表示。
 * @param root 用户输入的远端目录。
 * @returns 规范化后的相对目录。
 */
function normalizeRoot(root: string): string {
  return root.replace(/^\/+|\/+$/gu, '')
}

/**
 * @description 构造供设置页编辑的自备存储目标信息。
 * @param target 本机持久化目标。
 * @returns 包含解密凭据的目标设置。
 * @remarks 设备域仍只保存加密后的凭据。
 */
export async function toSummary(target: StoredSyncTarget): Promise<SyncTargetSummary> {
  switch (target.kind) {
    case 'webdav':
      return {
        targetId: target.targetId,
        kind: target.kind,
        baseUrl: target.baseUrl,
        root: target.root,
        username: target.username,
        authType: target.authType,
        password: await decryptPassword(target),
      }
    case 's3':
      return {
        targetId: target.targetId,
        kind: target.kind,
        bucket: target.bucket,
        region: target.region,
        endpoint: target.endpoint,
        forcePathStyle: target.forcePathStyle,
        prefix: target.prefix,
        accessKeyId: await decryptCredential(target.encryptedAccessKeyId, 'S3 访问密钥 ID'),
        secretAccessKey: await decryptCredential(target.encryptedSecretAccessKey, 'S3 秘密访问密钥'),
        sessionToken: await decryptCredential(target.encryptedSessionToken, 'S3 会话令牌'),
      }
    case 'r2':
      return {
        targetId: target.targetId,
        kind: target.kind,
        bucket: target.bucket,
        accountId: target.accountId,
        endpoint: target.endpoint,
        prefix: target.prefix,
        accessKeyId: await decryptCredential(target.encryptedAccessKeyId, 'R2 访问密钥 ID'),
        secretAccessKey: await decryptCredential(target.encryptedSecretAccessKey, 'R2 秘密访问密钥'),
      }
  }
}

/**
 * @description 移除同步错误消息中的连接凭据后供本机历史展示。
 * @param message 原始同步错误消息。
 * @param target 本轮自备存储目标。
 * @returns 已清理的错误文本；无法安全检查凭据时返回通用错误。
 */
export async function sanitizeHistoryError(message: string, target: StoredSyncTarget): Promise<string> {
  let secrets: string[]
  try {
    if (target.kind === 'webdav') {
      const password = await decryptPassword(target)
      secrets = [
        target.username,
        password,
        Buffer.from(`${target.username}:${password}`).toString('base64'),
      ]
    }
    else if (target.kind === 's3') {
      secrets = [
        await decryptCredential(target.encryptedAccessKeyId, 'S3 访问密钥 ID'),
        await decryptCredential(target.encryptedSecretAccessKey, 'S3 秘密访问密钥'),
        await decryptCredential(target.encryptedSessionToken, 'S3 会话令牌'),
      ]
    }
    else {
      secrets = [
        await decryptCredential(target.encryptedAccessKeyId, 'R2 访问密钥 ID'),
        await decryptCredential(target.encryptedSecretAccessKey, 'R2 秘密访问密钥'),
      ]
    }
  }
  catch {
    return '同步失败，错误详情已隐藏'
  }
  let sanitized = message
  for (const secret of secrets) {
    if (!secret)
      continue
    sanitized = sanitized.replaceAll(secret, '[凭据]')
    try {
      sanitized = sanitized.replaceAll(encodeURIComponent(secret), '[凭据]')
    }
    catch {
      continue
    }
  }
  return sanitized
    .replace(/(https?:\/\/)[^\s/@]+@/giu, '$1[凭据]@')
    .slice(0, 2000)
}
