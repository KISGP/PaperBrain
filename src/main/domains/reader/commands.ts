// reader 域命令：阅读进度（证据合并 + 自动估算；门控在主进程）。
import type { Cmd } from '../../app/backend'
import type { Json } from '../../infra/db/client'
import * as reading from './service'

export const commands: Record<string, Cmd> = {
  report_reading: (d, a) =>
    reading.reportReading(
      { core: d.core, emit: d.emit, isReadingActive: d.isReadingActive },
      String(a.paperId ?? ''),
      (a.delta ?? {}) as Json,
    ),
  reset_reading_progress: (d, a) =>
    reading.resetReadingProgress({ core: d.core, emit: d.emit }, String(a.paperId ?? '')),
}
