/**
 * @description reader 域命令：阅读进度（证据合并 + 自动估算；门控在主进程）。
 */

import { type Cmd } from '@main/app/backend'
import { reportReading, resetReadingProgress } from '@main/domains/reader/service'
import { isRecord } from '@main/infra/records'

export const commands: Record<string, Cmd> = {
  report_reading: (d, a) => {
    if (!isRecord(a.delta))
      throw new TypeError('阅读记录格式无效。')
    return reportReading(
      { core: d.core, emit: d.emit, isReadingActive: d.isReadingActive },
      String(a.paperId ?? ''),
      a.delta,
    )
  },
  reset_reading_progress: (d, a) =>
    resetReadingProgress({ core: d.core, emit: d.emit }, String(a.paperId ?? '')),
}
