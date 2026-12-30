import { type Deps } from '@main/app/backend'
import { addReadingSeconds, getReadingProgress, readingStatsById } from '@main/domains/papers'
import { isConflictResolutionBlocked, isSyncRunning } from '@main/domains/sync'
import { isStorageFrozen } from '@main/infra/freeze'
import { visibleReadingPaperIds } from '@main/tabs'
import { readingDay } from '@shared/lib/reading'
import log from 'electron-log/main'

// 每秒采样，连续阅读时每十秒写入一次，离开条目时提前结算。
const FLUSH_SECONDS = 10

/**
 * @description 以主进程的可见条目集合统一计时，避免分屏、切换附件或 PDF 进度上报重复累计。
 * @param deps 当前文库与事件广播。
 * @returns 关闭数据库前停止计时并结算余量的函数。
 */
export function startReadingTimer({ core, emit }: Pick<Deps, 'core' | 'emit'>): () => void {
  // 同步期间延迟写入，仍按采集时的本地日期归属，避免跨午夜后把昨天的时长算到今天。
  const pending = new Map<string, Map<string, number>>()
  const flush = (): void => {
    if (!pending.size || isStorageFrozen() || isSyncRunning() || isConflictResolutionBlocked(core))
      return
    const changed = new Set<string>()
    for (const [day, entries] of pending) {
      for (const [paperId, seconds] of entries) {
        try {
          // 关闭标签到写入之间，条目可能已经被删除。
          if (getReadingProgress(core.handle, paperId)) {
            addReadingSeconds(core, paperId, day, seconds)
            changed.add(paperId)
          }
          entries.delete(paperId)
        }
        catch (error) {
          log.warn('写入条目阅读时长失败，将在下一批重试', paperId, error)
        }
      }
      if (!entries.size)
        pending.delete(day)
    }
    // 已提交的秒数先从待写集合移除，通知失败也不会再次累加。
    for (const [paperId, stats] of readingStatsById(core.handle, [...changed]))
      emit('reading-stats-changed', { paperId, ...stats })
  }

  const timer = setInterval(() => {
    try {
      if (isStorageFrozen())
        return
      const visible = visibleReadingPaperIds()
      if (!visible.size && !pending.size)
        return
      const day = readingDay(new Date())
      const entries = pending.get(day) ?? new Map<string, number>()
      for (const paperId of visible)
        entries.set(paperId, (entries.get(paperId) ?? 0) + 1)
      if (entries.size)
        pending.set(day, entries)
      const crossedMidnight = pending.size > 1 || !pending.has(day)
      if (crossedMidnight || [...entries].some(([id, seconds]) => !visible.has(id) || seconds >= FLUSH_SECONDS))
        flush()
    }
    catch (error) {
      log.warn('统计条目阅读时长失败', error)
    }
  }, 1000)
  return () => {
    clearInterval(timer)
    try {
      flush()
      if (pending.size)
        log.warn('退出时仍有条目阅读时长未写入')
    }
    catch (error) {
      log.warn('退出时结算条目阅读时长失败', error)
    }
  }
}
