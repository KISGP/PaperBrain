import { errorMessage } from '@main/domains/sync/engine/codec'
import { type Core } from '@main/infra/core'
import { settings } from '@main/infra/db/drizzle'
import { SYNC_INTERVAL_MINUTES } from '@shared/sync'
import { eq } from 'drizzle-orm'
import log from 'electron-log/main'

const syncLog = log.scope('sync')
const SCHEDULE_KEY = 'sync-schedule'
const DEFAULT_INTERVAL_MINUTES = SYNC_INTERVAL_MINUTES.def
export const MIN_INTERVAL_MINUTES = SYNC_INTERVAL_MINUTES.min
export const MAX_INTERVAL_MINUTES = SYNC_INTERVAL_MINUTES.max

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

/**
 * @description 记录同步结果并依据当前设置重新计算下一次执行时间。
 * @param core 本机数据库上下文。
 * @param targetId 本轮同步目标标识。
 * @param error 失败原因；成功时为空。
 */
export function finishSchedule(core: Core, targetId: string, error: string | null): void {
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
 * @description 为当前目标初始化或读取自动同步计时。
 * @param core 本机数据库上下文。
 * @param targetId 当前同步目标标识；无目标时只读取间隔设置。
 * @param enabled 当前目标是否启用同步。
 * @returns 可用于界面展示和定时判断的计划。
 */
export function ensureSchedule(
  core: Core,
  targetId: string | null,
  enabled: boolean,
): SyncSchedule {
  const current = readSchedule(core)
  if (targetId === null)
    return { ...current, targetId: null, nextSyncAt: null }
  if (
    current.targetId === targetId
    && current.nextSyncAt === null
    && !enabled
  ) {
    return current
  }
  if (
    current.targetId === targetId
    && current.nextSyncAt !== null
    && enabled
  ) {
    return current
  }
  const next = {
    ...current,
    targetId,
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
export function readSchedule(core: Core): SyncSchedule {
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
export function writeSchedule(core: Core, schedule: SyncSchedule): void {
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
