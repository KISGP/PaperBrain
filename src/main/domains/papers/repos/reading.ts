import { type Core } from '@main/infra/core'
import { type DbHandle, newId } from '@main/infra/db/client'
import { papers, readingDaily } from '@main/infra/db/drizzle'
import { readLocalSetting, writeLocalSetting } from '@main/infra/secureSettings'
import { READING_DAY_COUNT, readingDay, type ReadingStats } from '@shared/lib/reading'
import { eq, inArray, sql } from 'drizzle-orm'
import log from 'electron-log/main'

const DEVICE_KEY = 'reading.deviceId'
let durationVersion = 0

/**
 * @description 高频计时只使时长排序缓存失效，保留其他列的排序和成员计数。
 */
export function readingDurationVersion(): number {
  return durationVersion
}

/**
 * @description 每批上报只读取评分所需的进度字段，避免反复加载附件和完整阅读统计。
 */
export function getReadingProgress(handle: DbHandle, paperId: string) {
  return handle.db.select({ progress: papers.progress, progressSource: papers.progressSource }).from(papers).where(eq(papers.id, paperId)).get()
}

/**
 * @description 设备标识仅存设备库，切换同步目标时仍写同一来源，避免重复累计。
 */
function readingDeviceId(core: Core): string {
  const stored = readLocalSetting(core, DEVICE_KEY)
  if (stored && /^[\w-]{21}$/.test(stored))
    return stored
  if (stored !== undefined)
    log.warn('阅读统计设备标识无效，将生成新标识。')
  const id = newId()
  writeLocalSetting(core, DEVICE_KEY, id)
  return id
}

/**
 * @description 按采集日期累加本机的条目时长。同步按复合主键覆盖同一份累计值。
 * @param core 当前文库与设备库。
 * @param itemId 论文标识。
 * @param day 采集地日期。
 * @param seconds 已通过活跃阅读校验的秒数。
 */
export function addReadingSeconds(core: Core, itemId: string, day: string, seconds: number): void {
  const deviceId = readingDeviceId(core)
  core.handle.db.insert(readingDaily)
    .values({ itemId, day, deviceId, seconds })
    .onConflictDoUpdate({
      target: [readingDaily.itemId, readingDaily.day, readingDaily.deviceId],
      set: { seconds: sql`${readingDaily.seconds} + ${seconds}` },
    })
    .run()
  durationVersion++
}

// 同步数据可能来自外部文库。无效行不参与曲线和累计时长排序。
const valid = sql`typeof(${readingDaily.seconds}) = 'integer' AND ${readingDaily.seconds} between 1 and 9007199254740991
  AND date(${readingDaily.day}, '+0 days') = ${readingDaily.day}`
export const totalReadingSeconds = sql<number>`sum(case when ${valid} then ${readingDaily.seconds} else 0 end)`

/**
 * @description 一批查询当前窗口的各设备统计，较早的日期只返回合计值。
 * @param handle 当前文库连接。
 * @param ids 当前页论文标识。
 * @returns 按论文标识索引的总时长和最近三十天明细。
 */
export function readingStatsById(handle: DbHandle, ids: string[]): Map<string, ReadingStats> {
  const result = new Map<string, ReadingStats>()
  if (!ids.length)
    return result
  const now = new Date()
  const first = readingDay(now, 1 - READING_DAY_COUNT)
  const today = readingDay(now)
  const rows = handle.db
    .select({
      itemId: readingDaily.itemId,
      day: sql<string | null>`case when ${readingDaily.day} between ${first} and ${today} then ${readingDaily.day} end`.as('recent_day'),
      seconds: totalReadingSeconds,
      invalid: sql<number>`count(*) - count(case when ${valid} then 1 end)`,
    })
    .from(readingDaily)
    .where(inArray(readingDaily.itemId, ids))
    .groupBy(readingDaily.itemId, sql`recent_day`)
    .all()
  for (const row of rows) {
    if (row.invalid)
      log.warn('已跳过无效的每日阅读记录', row.itemId, row.invalid)
    const stats: ReadingStats = result.get(row.itemId) ?? { readingSeconds: 0, readingDays: {} }
    stats.readingSeconds += row.seconds
    if (row.day && row.seconds)
      stats.readingDays[row.day] = row.seconds
    result.set(row.itemId, stats)
  }
  return result
}
