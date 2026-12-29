import { randomUUID } from 'node:crypto'
import { rebuildRemoteLibrary, RemoteSchemaOutdatedError, runSync } from '@main/domains/sync/engine'
import { errorMessage } from '@main/domains/sync/engine/codec'
import { isConflictResolutionBlocked, recoverConflictResolution } from '@main/domains/sync/engine/conflictCommit'
import { resolveSyncConflicts } from '@main/domains/sync/engine/conflicts'
import { hasPathRecovery } from '@main/domains/sync/engine/pathRecovery'
import { clearSyncJournal, getPendingConflicts, hasConflictResolutionPlan, hasRemoteRebuildPlan, readSyncJournal, writeSyncJournal } from '@main/domains/sync/engine/state'
import { type SyncProgressUpdate } from '@main/domains/sync/engine/types'
import { type Core, type Emitter } from '@main/infra/core'
import { settings } from '@main/infra/db/drizzle'
import {
  SYNC_MODE_DEFAULT,
  SYNC_MODE_OPTIONS,
  type SyncConfiguration,
  type SyncConflictResolution,
  type SyncHistoryItem,
  type SyncMode,
  type SyncProgress,
  type SyncRunResult,
  type SyncSchemaGate,
} from '@shared/sync'
import { eq } from 'drizzle-orm'
import log from 'electron-log/main'
import { createSyncHistoryEntry, saveSyncHistory } from './history'
import { isSyncRunning, openSyncLock, runExclusive, withSyncLock } from './lock'
import { ensureSchedule, finishSchedule, MAX_INTERVAL_MINUTES, MIN_INTERVAL_MINUTES, readSchedule, writeSchedule } from './schedule'
import {
  createBackend,
  readSyncEnabled,
  readTarget,
  reencryptStoredTargetCredentials,
  sanitizeHistoryError,
  toSummary,
  writeSyncEnabled,
} from './target'

export { isConflictResolutionBlocked } from '@main/domains/sync/engine/conflictCommit'

const syncLog = log.scope('sync')
const MODE_KEY = 'sync-mode'
const DEFAULT_SYNC_MODE: SyncMode = SYNC_MODE_DEFAULT
const SCHEDULER_TICK_MS = 30_000

let currentSyncProgress: SyncProgress | null = null

/**
 * @description 读取当前同步目标，并解密设置页预填所需的密码。
 * @param core 本机数据库上下文。
 * @returns 包含已保存密码的目标设置；未配置时返回空目标。
 * @remarks 密码经设置 IPC 返回渲染层，设备域仍只保存加密后的密码。
 */
export async function getConfiguration(core: Core): Promise<SyncConfiguration> {
  const target = readTarget(core)
  const enabled = readSyncEnabled(core, target)
  const schedule = ensureSchedule(core, target?.targetId ?? null, enabled)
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
  if (isSyncRunning())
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
  if (isSyncRunning())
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
  if (isSyncRunning())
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
  ensureSchedule(core, target.targetId, true)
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
 * @description 检查是否到达自动同步时间；应用启动后会补跑一次过期任务。
 * @param core 本机数据库上下文。
 * @param emit 主进程事件发射器。
 */
async function checkScheduledSync(core: Core, emit?: Emitter): Promise<void> {
  const target = readTarget(core)
  if (!target || !readSyncEnabled(core, target))
    return
  const schedule = ensureSchedule(core, target.targetId, true)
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
