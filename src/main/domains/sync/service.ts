import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { normalizeStorageEndpoint, normalizeSyncPrefix } from '@main/domains/sync/backends/files'
import { checkR2Connection, createR2Backend } from '@main/domains/sync/backends/r2'
import { checkS3Connection, createS3Backend } from '@main/domains/sync/backends/s3'
import { checkWebDavConnection, createWebDavBackend } from '@main/domains/sync/backends/webdav'
import { rebuildRemoteLibrary, RemoteSchemaOutdatedError, runSync } from '@main/domains/sync/engine'
import { errorMessage } from '@main/domains/sync/engine/codec'
import { isConflictResolutionBlocked, recoverConflictResolution } from '@main/domains/sync/engine/conflictCommit'
import { resolveSyncConflicts } from '@main/domains/sync/engine/conflicts'
import { hasPathRecovery } from '@main/domains/sync/engine/pathRecovery'
import { appendSyncHistory, clearSyncJournal, getPendingConflicts, hasConflictResolutionPlan, hasRemoteRebuildPlan, readSyncHistory, readSyncJournal, writeSyncJournal } from '@main/domains/sync/engine/state'
import { type SyncProgressUpdate } from '@main/domains/sync/engine/types'
import { type WebDavConnection } from '@main/domains/sync/types'
import { type Core, type Emitter } from '@main/infra/core'
import { settings } from '@main/infra/db/drizzle'
import { isRecord } from '@main/infra/records'
import { decryptSecureText, encryptSecureText } from '@main/infra/secureSettings'
import {
  type R2ConnectionInput,
  type R2TargetSummary,
  type S3ConnectionInput,
  type S3TargetSummary,
  SYNC_INTERVAL_MINUTES,
  SYNC_MODE_DEFAULT,
  SYNC_MODE_OPTIONS,
  type SyncConfiguration,
  type SyncConflictResolution,
  type SyncHistoryEntry,
  type SyncHistoryItem,
  type SyncMode,
  type SyncProgress,
  type SyncRunResult,
  type SyncSchemaGate,
  type SyncTargetSummary,
  WEBDAV_AUTH_OPTIONS,
  type WebDavAuthType,
  type WebDavConnectionInput,
  type WebDavTargetSummary,
} from '@shared/sync'
import Database from 'better-sqlite3'
import { eq } from 'drizzle-orm'
import { safeStorage } from 'electron'
import log from 'electron-log/main'

export { isConflictResolutionBlocked } from '@main/domains/sync/engine/conflictCommit'

const syncLog = log.scope('sync')
const TARGET_KEY = 'sync-target'
const SCHEDULE_KEY = 'sync-schedule'
const ENABLED_KEY = 'sync-enabled'
const MODE_KEY = 'sync-mode'
const DEFAULT_SYNC_MODE: SyncMode = SYNC_MODE_DEFAULT
const DEFAULT_INTERVAL_MINUTES = SYNC_INTERVAL_MINUTES.def
const MIN_INTERVAL_MINUTES = SYNC_INTERVAL_MINUTES.min
const MAX_INTERVAL_MINUTES = SYNC_INTERVAL_MINUTES.max
const SCHEDULER_TICK_MS = 30_000

/**
 * @description 当前自备存储自动同步计划。
 */
interface SyncSchedule {
  intervalMinutes: number
  targetId: string | null
  nextSyncAt: number | null
  lastSyncAt: number | null
  lastSyncError: string | null
}

let activeSync: Promise<SyncRunResult> | null = null
let currentSyncProgress: SyncProgress | null = null

/**
 * @description 判断同步是否持有文库快照，供需避开同步写入的本地提交判断。
 */
export function isSyncRunning(): boolean {
  return activeSync !== null
}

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
type StoredSyncTarget = StoredWebDavTarget | StoredS3Target | StoredR2Target

/**
 * @description 读取当前同步目标，并解密设置页预填所需的密码。
 * @param core 本机数据库上下文。
 * @returns 包含已保存密码的目标设置；未配置时返回空目标。
 * @remarks 密码经设置 IPC 返回渲染层，设备域仍只保存加密后的密码。
 */
export async function getConfiguration(core: Core): Promise<SyncConfiguration> {
  const target = readTarget(core)
  const enabled = readSyncEnabled(core, target)
  const schedule = ensureSchedule(core, target, enabled)
  const journal = target
    ? readSyncJournal(core, target.targetId)
    : null
  return {
    target: target
      ? await toSummary(target)
      : null,
    enabled,
    mode: readSyncMode(core),
    intervalMinutes: schedule.intervalMinutes,
    nextSyncAt: target && enabled
      ? schedule.nextSyncAt
      : null,
    lastSyncAt: schedule.lastSyncAt,
    lastSyncError: schedule.lastSyncError,
    activeSync: enabled
      ? currentSyncProgress ?? (journal?.status === 'running'
        ? journal.progress
        : null)
      : null,
    conflicts: target
      ? getPendingConflicts(core, target.targetId)
      : [],
    schemaGate: journal?.schemaGate ?? null,
  }
}

/**
 * @description 读取本机保存的最近 50 次同步历史。
 * @param core 本机数据库上下文。
 * @returns 按完成时间从新到旧排列的历史记录。
 */
export function getHistory(core: Core): SyncHistoryEntry[] {
  return readSyncHistory(core)
}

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
  if (activeSync)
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
  if (activeSync)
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
  if (activeSync)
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
 * @description 保存自动同步间隔并从当前时间重新计时。
 * @param core 本机数据库上下文。
 * @param intervalMinutes 自动同步间隔，范围为 1 至 10080 分钟。
 * @returns 更新后的同步设置。
 */
export async function setSyncInterval(
  core: Core,
  intervalMinutes: number,
): Promise<SyncConfiguration> {
  if (
    !Number.isInteger(intervalMinutes)
    || intervalMinutes < MIN_INTERVAL_MINUTES
    || intervalMinutes > MAX_INTERVAL_MINUTES
  ) {
    throw new Error(`自动同步间隔须为 ${MIN_INTERVAL_MINUTES} 至 ${MAX_INTERVAL_MINUTES} 分钟的整数`)
  }
  const target = readTarget(core)
  const enabled = readSyncEnabled(core, target)
  const schedule = readSchedule(core)
  writeSchedule(core, {
    ...schedule,
    intervalMinutes,
    targetId: target?.targetId ?? null,
    nextSyncAt:
      target && enabled
        ? Date.now() + intervalMinutes * 60_000
        : null,
  })
  return getConfiguration(core)
}

/**
 * @description 开启或关闭本机自备存储同步，并保留当前目标及其凭据。
 * @param core 本机数据库上下文。
 * @param enabled 同步是否启用。
 * @returns 更新后的同步设置。
 * @remarks 关闭期间自动、手动和冲突裁决同步均不可执行；重新开启后从当前时间重新计时。
 */
export async function setSyncEnabled(
  core: Core,
  enabled: boolean,
): Promise<SyncConfiguration> {
  if (typeof enabled !== 'boolean')
    throw new TypeError('同步启用状态格式无效')
  if (activeSync)
    throw new Error('同步进行中，暂时不能切换同步开关')
  return withSyncLock(core, async () => {
    const target = readTarget(core)
    if (enabled && !target)
      throw new Error('请先配置自备存储同步目标')
    if (readSyncEnabled(core, target) === enabled)
      return getConfiguration(core)

    writeSyncEnabled(core, enabled)
    const schedule = readSchedule(core)
    writeSchedule(core, {
      ...schedule,
      targetId: target?.targetId ?? null,
      nextSyncAt:
        target && enabled
          ? Date.now() + schedule.intervalMinutes * 60_000
          : null,
    })
    return getConfiguration(core)
  })
}

/**
 * @description 保存本机的自备存储同步方向。
 * @param core 本机数据库上下文。
 * @param mode 双向、只推送或只拉取模式。
 * @returns 更新后的同步设置。
 */
export async function setSyncMode(core: Core, mode: SyncMode): Promise<SyncConfiguration> {
  if (activeSync)
    throw new Error('同步进行中，暂时不能切换同步方向')
  if (!SYNC_MODE_OPTIONS.some(option => option.value === mode)) {
    throw new Error('同步方向格式无效')
  }
  core.localHandle.db
    .insert(settings)
    .values({ key: MODE_KEY, value: mode })
    .onConflictDoUpdate({
      target: settings.key,
      set: { value: mode },
    })
    .run()
  return getConfiguration(core)
}

/**
 * @description 按当前自备存储目标和本机同步方向执行一轮同步。
 * @param core 本机数据库上下文。
 * @param emit 主进程事件发射器。
 * @returns 本轮传输摘要及冲突数。
 * @remarks 同一主进程中的定时和手动触发按轮次串行执行。
 */
export function sync(core: Core, emit?: Emitter): Promise<SyncRunResult> {
  return runExclusive(() => withSyncLock(core, () => {
    const recovered = recoverConflictResolution(core)
    if (recovered && !recovered.finished)
      emit?.('server-changed', null)
    return performSync(core, emit)
  }))
}

/**
 * @description 按用户选择应用冲突值，并再次同步剩余变更。
 * @param core 本机数据库上下文。
 * @param resolutions 用户提交的冲突裁决。
 * @param emit 主进程事件发射器。
 * @returns 冲突裁决后重新同步的结果。
 */
export function resolveConflicts(
  core: Core,
  resolutions: SyncConflictResolution[],
  emit?: Emitter,
): Promise<SyncRunResult> {
  if (!Array.isArray(resolutions) || resolutions.length === 0) {
    throw new Error('请选择至少一项待处理冲突')
  }
  for (const resolution of resolutions) {
    if (
      !resolution
      || typeof resolution.conflictId !== 'string'
      || (resolution.choice !== 'local' && resolution.choice !== 'remote')
    ) {
      throw new Error('同步冲突裁决格式无效')
    }
  }
  return runExclusive(() => withSyncLock(core, async () => {
    const recovered = recoverConflictResolution(core)
    if (recovered && !recovered.finished)
      emit?.('server-changed', null)
    const target = readTarget(core)
    if (!target)
      throw new Error('请先配置自备存储同步目标')
    if (!readSyncEnabled(core, target))
      throw new Error('自备存储同步已关闭')
    const remaining = recovered?.targetId === target.targetId
      ? resolutions.filter(resolution => !recovered.conflictIds.includes(resolution.conflictId))
      : resolutions
    if (remaining.length) {
      const backend = await createBackend(target)
      await resolveSyncConflicts(core, target.targetId, remaining, backend, readSyncMode(core))
      emit?.('server-changed', null)
    }
    return performSync(core, emit)
  }), true)
}

/**
 * @description 以本机文库覆盖升级远端：远端清单结构版本过旧时的唯一放行动作。
 * @param core 本机数据库上下文。
 * @param emit 主进程事件发射器。
 * @returns 覆盖升级的传输摘要。
 * @remarks 与定时/手动同步共用串行队列与跨进程独占锁；远端独有内容被本机状态替换，
 *          共同基线重置为本机全量、待处理冲突清空。指针发布后的本机收尾可在下一次同步恢复。
 */
export async function rebuildRemote(core: Core, emit?: Emitter): Promise<SyncRunResult> {
  if (activeSync)
    throw new Error('同步进行中，请等待同步结束后再覆盖升级远端')
  return runExclusive(() => withSyncLock(core, async () => {
    const target = readTarget(core)
    if (!target)
      throw new Error('请先配置自备存储同步目标')
    await reencryptStoredTargetCredentials(core, target)
    const startedAt = Date.now()
    const runId = randomUUID()
    const mode = readSyncMode(core)
    const historyItems: SyncHistoryItem[] = []
    let progress: SyncProgress = {
      runId,
      phase: 'reading',
      currentItem: null,
      completed: 0,
      total: 1,
      bytesUp: 0,
      bytesDown: 0,
      updatedAt: Date.now(),
    }
    const previousGate = readSyncJournal(core, target.targetId)?.schemaGate ?? null
    try {
      currentSyncProgress = progress
      emit?.('sync-progress', progress)
      const backend = await createBackend(target)
      const output = await rebuildRemoteLibrary(
        core,
        target.targetId,
        backend,
        (update) => {
          progress = {
            ...update,
            runId,
            updatedAt: Date.now(),
          }
          currentSyncProgress = progress
          emit?.('sync-progress', progress)
        },
        item => historyItems.push(item),
      )
      const result: SyncRunResult = {
        status: 'completed',
        uploadedRecords: output.uploadedRecords,
        downloadedRecords: 0,
        uploadedFiles: output.uploadedFiles,
        downloadedFiles: 0,
        conflicts: 0,
        bytesUp: output.bytesUp,
        bytesDown: output.bytesDown,
      }
      saveSyncHistory(core, createSyncHistoryEntry(
        target,
        mode,
        runId,
        startedAt,
        Date.now(),
        result,
        historyItems,
        output.bytesUp,
        output.bytesDown,
        null,
      ))
      clearSyncJournal(core, target.targetId)
      syncLog.info(`覆盖升级远端完成: recordsUp=${output.uploadedRecords} filesUp=${output.uploadedFiles} bytesUp=${output.bytesUp}`)
      return result
    }
    catch (error) {
      const message = error instanceof Error
        ? error.message
        : String(error)
      const safeMessage = await sanitizeHistoryError(message, target)
      saveSyncHistory(core, createSyncHistoryEntry(
        target,
        mode,
        runId,
        startedAt,
        Date.now(),
        null,
        historyItems,
        progress.bytesUp,
        progress.bytesDown,
        safeMessage,
      ))
      writeSyncJournal(core, target.targetId, {
        status: 'failed',
        progress,
        error: safeMessage,
        schemaGate: previousGate,
      })
      syncLog.error(`覆盖升级远端失败: ${safeMessage}`)
      throw new Error(safeMessage)
    }
    finally {
      currentSyncProgress = null
      emit?.('sync-progress', null)
    }
  }))
}

/**
 * @description 在附件扫描和业务服务启动前补完本机裁决。
 */
export function recoverConflictResolutionOnStartup(core: Core): void {
  if (!hasConflictResolutionPlan(core) && !hasPathRecovery(core) && !isConflictResolutionBlocked(core))
    return
  const lock = openSyncLock(core)
  try {
    recoverConflictResolution(core)
  }
  finally {
    lock.close()
  }
}

/**
 * @description 启动应用级自动同步定时器，并在启动时补跑已到期的一轮。
 * @param core 本机数据库上下文。
 * @param emit 主进程事件发射器。
 * @returns 停止定时器的函数。
 */
export function startScheduler(core: Core, emit?: Emitter): () => void {
  let checking = false
  const timer = setInterval(() => {
    if (checking)
      return
    checking = true
    void checkScheduledSync(core, emit)
      .catch((error: unknown) => {
        syncLog.error(`自动同步检查失败: ${errorMessage(error)}`)
      })
      .finally(() => {
        checking = false
      })
  }, SCHEDULER_TICK_MS)
  checking = true
  void recoverOrCheckScheduledSync(core, emit)
    .catch((error: unknown) => {
      syncLog.error(`启动时同步检查失败: ${errorMessage(error)}`)
    })
    .finally(() => {
      checking = false
    })
  return () => clearInterval(timer)
}

/**
 * @description 执行一轮同步并持久化成功或失败状态及下次时间。
 * @param core 本机数据库上下文。
 * @param emit 主进程事件发射器。
 * @returns 本轮同步结果。
 */
async function performSync(core: Core, emit?: Emitter): Promise<SyncRunResult> {
  const target = readTarget(core)
  if (!target)
    throw new Error('请先配置自备存储同步目标')
  if (!readSyncEnabled(core, target))
    throw new Error('自备存储同步已关闭')
  await reencryptStoredTargetCredentials(core, target)
  ensureSchedule(core, target, true)
  const startedAt = Date.now()
  const mode = readSyncMode(core)
  const historyItems: SyncHistoryItem[] = []
  const previousJournal = readSyncJournal(core, target.targetId)
  const runId = previousJournal?.status === 'running'
    ? previousJournal.progress.runId
    : randomUUID()
  let progress: SyncProgress = {
    runId,
    phase: 'reading',
    currentItem: null,
    completed: 0,
    total: 1,
    bytesUp: 0,
    bytesDown: 0,
    updatedAt: Date.now(),
  }
  let lastJournalWrite = progress.updatedAt
  let lastProgressEmit = 0
  let persistedPhase: SyncProgress['phase'] = progress.phase
  let emittedPhase: SyncProgress['phase'] | null = null
  const report = (update: SyncProgressUpdate) => {
    progress = {
      ...update,
      runId,
      updatedAt: Date.now(),
    }
    currentSyncProgress = progress
    const phaseChanged = persistedPhase !== progress.phase
    if (phaseChanged || progress.updatedAt - lastJournalWrite >= 5000) {
      writeSyncJournal(core, target.targetId, { status: 'running', progress, error: null })
      lastJournalWrite = progress.updatedAt
      persistedPhase = progress.phase
    }
    if (
      emit
      && (emittedPhase !== progress.phase || progress.completed === progress.total || progress.updatedAt - lastProgressEmit >= 100)
    ) {
      emit('sync-progress', progress)
      lastProgressEmit = progress.updatedAt
      emittedPhase = progress.phase
    }
  }
  writeSyncJournal(core, target.targetId, { status: 'running', progress, error: null })
  currentSyncProgress = progress
  emit?.('sync-progress', progress)
  try {
    const backend = await createBackend(target)
    const output = await runSync(
      core,
      target.targetId,
      backend,
      report,
      previousJournal !== null,
      mode,
      item => historyItems.push(item),
    )
    saveSyncHistory(core, createSyncHistoryEntry(
      target,
      mode,
      runId,
      startedAt,
      Date.now(),
      output.result,
      historyItems,
      progress.bytesUp,
      progress.bytesDown,
      null,
    ))
    clearSyncJournal(core, target.targetId)
    currentSyncProgress = null
    emit?.('sync-progress', null)
    finishSchedule(core, target.targetId, null)
    syncLog.info(
      `同步完成: recordsUp=${output.result.uploadedRecords} recordsDown=${output.result.downloadedRecords} filesUp=${output.result.uploadedFiles} filesDown=${output.result.downloadedFiles} conflicts=${output.result.conflicts} durationMs=${Date.now() - startedAt}`,
    )
    return output.result
  }
  catch (error) {
    const message = error instanceof Error
      ? error.message
      : String(error)
    // 错误原文可能带地址/凭据：历史、journal、计划与日志统一使用脱敏文本
    const safeMessage = await sanitizeHistoryError(message, target)
    // 远端结构版本过旧的失败轮携带门禁状态，供设置页展示覆盖升级入口；其余失败清除旧门禁
    const schemaGate: SyncSchemaGate | null = error instanceof RemoteSchemaOutdatedError
      ? {
          remoteSchemaVersion: error.remoteSchemaVersion,
          localSchemaVersion: error.localSchemaVersion,
        }
      : null
    saveSyncHistory(core, createSyncHistoryEntry(
      target,
      mode,
      runId,
      startedAt,
      Date.now(),
      null,
      historyItems,
      progress.bytesUp,
      progress.bytesDown,
      safeMessage,
    ))
    writeSyncJournal(core, target.targetId, {
      status: 'failed',
      progress,
      error: safeMessage,
      schemaGate,
    })
    currentSyncProgress = null
    emit?.('sync-progress', null)
    finishSchedule(core, target.targetId, safeMessage)
    syncLog.error(`同步失败: ${safeMessage}`)
    // 上抛统一使用脱敏文本:原始错误可能带目标地址与凭据,直达渲染层 toast
    throw new Error(safeMessage)
  }
}

/**
 * @description 构造一轮同步的可展示历史摘要。
 * @param target 本轮自备存储目标。
 * @param mode 本轮同步方向。
 * @param runId 本轮同步标识。
 * @param startedAt 开始时间戳。
 * @param completedAt 结束时间戳。
 * @param result 成功返回的传输结果；失败时为空。
 * @param items 已完成的同步项目。
 * @param bytesUp 主进程观察到的发送字节数。
 * @param bytesDown 主进程观察到的接收字节数。
 * @param error 已移除凭据的失败原因。
 * @returns 不含连接凭据和文库内容的历史摘要。
 */
function createSyncHistoryEntry(
  target: StoredSyncTarget,
  mode: SyncMode,
  runId: string,
  startedAt: number,
  completedAt: number,
  result: SyncRunResult | null,
  items: SyncHistoryItem[],
  bytesUp: number,
  bytesDown: number,
  error: string | null,
): SyncHistoryEntry {
  const count = (kind: SyncHistoryItem['kind'], action: SyncHistoryItem['action']) =>
    items.filter(item => item.kind === kind && item.action === action).length
  return {
    runId,
    targetKind: target.kind,
    targetLabel: syncTargetLabel(target),
    mode,
    startedAt,
    completedAt,
    status: result
      ? result.conflicts
        ? 'conflicts'
        : items.length
          ? 'completed'
          : 'no-changes'
      : 'failed',
    uploadedRecords: count('record', 'upload'),
    downloadedRecords: count('record', 'download'),
    uploadedFiles: count('file', 'upload'),
    downloadedFiles: count('file', 'download'),
    deletedRecords: count('record', 'upload-delete') + count('record', 'download-delete'),
    deletedFiles: count('file', 'upload-delete') + count('file', 'download-delete'),
    conflicts: count('conflict', 'conflict'),
    bytesUp: result?.bytesUp ?? bytesUp,
    bytesDown: result?.bytesDown ?? bytesDown,
    error,
    items: [...items],
  }
}

/**
 * @description 保存同步历史；记录写入失败时仅记录日志，不改变同步结果。
 * @param core 本机数据库上下文。
 * @param entry 本轮同步历史。
 */
function saveSyncHistory(core: Core, entry: SyncHistoryEntry): void {
  try {
    appendSyncHistory(core, entry)
  }
  catch (error) {
    syncLog.error(`同步历史保存失败: ${errorMessage(error)}`)
  }
}

/**
 * @description 生成不含凭据的同步目标名称。
 * @param target 本机保存的自备存储目标。
 * @returns 可显示的服务地址或桶名称。
 */
function syncTargetLabel(target: StoredSyncTarget): string {
  if (target.kind === 'webdav') {
    try {
      const url = new URL(target.baseUrl)
      url.username = ''
      url.password = ''
      url.search = ''
      url.hash = ''
      return `${url.host}${url.pathname.replace(/\/$/u, '')}/${target.root}`
    }
    catch {
      return `WebDAV · ${target.root}`
    }
  }
  const prefix = target.prefix.replace(/\/$/u, '')
  return prefix
    ? `${target.bucket} · ${prefix}`
    : target.bucket
}

/**
 * @description 移除同步错误消息中的连接凭据后供本机历史展示。
 * @param message 原始同步错误消息。
 * @param target 本轮自备存储目标。
 * @returns 已清理的错误文本；无法安全检查凭据时返回通用错误。
 */
async function sanitizeHistoryError(message: string, target: StoredSyncTarget): Promise<string> {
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

/**
 * @description 串行执行一项同步操作，合并定时、手动和冲突裁决触发。
 * @param operation 待执行的同步操作。
 * @param queueWhenBusy 已有同步时是否排队等待后再执行。
 * @returns 操作结果。
 */
function runExclusive(
  operation: () => Promise<SyncRunResult>,
  queueWhenBusy = false,
): Promise<SyncRunResult> {
  if (activeSync) {
    if (!queueWhenBusy)
      return activeSync
    const current = activeSync
    return current.catch(() => undefined).then(() => runExclusive(operation, true))
  }
  activeSync = operation().finally(() => {
    activeSync = null
  })
  return activeSync
}

/**
 * @description 记录同步结果并依据当前设置重新计算下一次执行时间。
 * @param core 本机数据库上下文。
 * @param targetId 本轮同步目标标识。
 * @param error 失败原因；成功时为空。
 */
function finishSchedule(core: Core, targetId: string, error: string | null): void {
  const current = readSchedule(core)
  if (current.targetId !== targetId)
    return
  const now = Date.now()
  writeSchedule(core, {
    ...current,
    lastSyncAt: now,
    lastSyncError: error,
    nextSyncAt: now + current.intervalMinutes * 60_000,
  })
}

/**
 * @description 检查是否到达自动同步时间；应用启动后会补跑一次过期任务。
 * @param core 本机数据库上下文。
 * @param emit 主进程事件发射器。
 */
async function checkScheduledSync(core: Core, emit?: Emitter): Promise<void> {
  const target = readTarget(core)
  if (!target || !readSyncEnabled(core, target))
    return
  const schedule = ensureSchedule(core, target, true)
  if (!isConflictResolutionBlocked(core) && (schedule.nextSyncAt === null || Date.now() < schedule.nextSyncAt))
    return
  try {
    await sync(core, emit)
  }
  catch (error) {
    syncLog.error(`自动同步失败: ${errorMessage(error)}`)
  }
}

/**
 * @description 优先恢复异常退出时的同步，否则检查已到期的定时任务。
 * @param core 本机数据库上下文。
 * @param emit 主进程事件发射器。
 */
async function recoverOrCheckScheduledSync(core: Core, emit?: Emitter): Promise<void> {
  const target = readTarget(core)
  if (
    target
    && readSyncEnabled(core, target)
    && (hasRemoteRebuildPlan(core, target.targetId) || readSyncJournal(core, target.targetId)?.status === 'running')
  ) {
    await sync(core, emit)
    return
  }
  await checkScheduledSync(core, emit)
}

/**
 * @description 通过 dataDir 下的 SQLite 独占事务阻止多个进程同时同步。
 * @param core 当前文库上下文。
 * @param operation 需要互斥执行的同步操作。
 * @returns 操作结果。
 * @remarks 进程退出时 SQLite 会释放独占锁。
 */
async function withSyncLock<T>(core: Core, operation: () => Promise<T>): Promise<T> {
  const lock = openSyncLock(core)
  try {
    return await operation()
  }
  finally {
    lock.close()
  }
}

/**
 * @description 打开并持有同步专用 SQLite 独占锁，关闭连接时释放。
 */
function openSyncLock(core: Core): Database.Database {
  const lock = new Database(join(core.dataDir, '.sync.lock.sqlite'))
  try {
    lock.pragma('busy_timeout = 1500')
    lock.exec('BEGIN EXCLUSIVE')
  }
  catch (error) {
    lock.close()
    if (error && typeof error === 'object' && 'code' in error && (error as { code?: unknown }).code === 'SQLITE_BUSY') {
      throw new Error('此文库正在另一个 PaperBrain 进程中同步')
    }
    throw error
  }
  return lock
}

/**
 * @description 为当前目标初始化或读取自动同步计时。
 * @param core 本机数据库上下文。
 * @param target 当前自备存储目标；无目标时只读取间隔设置。
 * @param enabled 当前目标是否启用同步。
 * @returns 可用于界面展示和定时判断的计划。
 */
function ensureSchedule(
  core: Core,
  target: StoredSyncTarget | null,
  enabled: boolean,
): SyncSchedule {
  const current = readSchedule(core)
  if (!target)
    return { ...current, targetId: null, nextSyncAt: null }
  if (
    current.targetId === target.targetId
    && current.nextSyncAt === null
    && !enabled
  ) {
    return current
  }
  if (
    current.targetId === target.targetId
    && current.nextSyncAt !== null
    && enabled
  ) {
    return current
  }
  const next = {
    ...current,
    targetId: target.targetId,
    nextSyncAt: enabled
      ? Date.now() + current.intervalMinutes * 60_000
      : null,
  }
  writeSchedule(core, next)
  return next
}

/**
 * @description 读取本地自动同步计划并检查其数值范围。
 * @param core 本机数据库上下文。
 * @returns 已校验计划；数据损坏时返回默认间隔。
 */
function readSchedule(core: Core): SyncSchedule {
  const row = core.localHandle.db
    .select({ value: settings.value })
    .from(settings)
    .where(eq(settings.key, SCHEDULE_KEY))
    .get()
  if (!row?.value) {
    return {
      intervalMinutes: DEFAULT_INTERVAL_MINUTES,
      targetId: null,
      nextSyncAt: null,
      lastSyncAt: null,
      lastSyncError: null,
    }
  }
  try {
    const value = JSON.parse(row.value) as Partial<SyncSchedule>
    if (
      typeof value.intervalMinutes !== 'number'
      || !Number.isInteger(value.intervalMinutes)
      || value.intervalMinutes < MIN_INTERVAL_MINUTES
      || value.intervalMinutes > MAX_INTERVAL_MINUTES
      || !(value.targetId === null || typeof value.targetId === 'string')
      || !(value.nextSyncAt === null || (typeof value.nextSyncAt === 'number' && Number.isFinite(value.nextSyncAt)))
      || !(value.lastSyncAt === null || (typeof value.lastSyncAt === 'number' && Number.isFinite(value.lastSyncAt)))
      || !(value.lastSyncError === null || typeof value.lastSyncError === 'string')
    ) {
      throw new Error('同步计划字段无效')
    }
    return value as SyncSchedule
  }
  catch (error) {
    syncLog.error(`本机自动同步计划损坏，已使用默认间隔: ${errorMessage(error)}`)
    return {
      intervalMinutes: DEFAULT_INTERVAL_MINUTES,
      targetId: null,
      nextSyncAt: null,
      lastSyncAt: null,
      lastSyncError: null,
    }
  }
}

/**
 * @description 保存自动同步计划到设备域设置。
 * @param core 本机数据库上下文。
 * @param schedule 已校验的同步计划。
 */
function writeSchedule(core: Core, schedule: SyncSchedule): void {
  core.localHandle.db
    .insert(settings)
    .values({
      key: SCHEDULE_KEY,
      value: JSON.stringify(schedule),
    })
    .onConflictDoUpdate({
      target: settings.key,
      set: {
        value: JSON.stringify(schedule),
      },
    })
    .run()
}

/**
 * @description 读取本机同步方向并将未知值降级为双向。
 * @param core 本机数据库上下文。
 * @returns 已校验的同步方向。
 */
function readSyncMode(core: Core): SyncMode {
  const row = core.localHandle.db
    .select({ value: settings.value })
    .from(settings)
    .where(eq(settings.key, MODE_KEY))
    .get()
  const mode = SYNC_MODE_OPTIONS.find(option => option.value === row?.value)?.value
  if (mode)
    return mode
  if (row?.value)
    syncLog.error('本机同步方向无效，已使用双向模式')
  return DEFAULT_SYNC_MODE
}

/**
 * @description 创建当前目标对应的 Files SDK 文件后端。
 * @param target 本机持久化的同步目标。
 * @returns 同步引擎使用的文件后端。
 */
async function createBackend(target: StoredSyncTarget) {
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
function readSyncEnabled(core: Core, target: StoredSyncTarget | null): boolean {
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
function writeSyncEnabled(core: Core, enabled: boolean): void {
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
function readTarget(core: Core): StoredSyncTarget | null {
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
async function reencryptStoredTargetCredentials(core: Core, target: StoredSyncTarget): Promise<void> {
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
async function toSummary(target: StoredSyncTarget): Promise<SyncTargetSummary> {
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
