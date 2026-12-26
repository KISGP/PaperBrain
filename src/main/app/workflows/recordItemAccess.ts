import { type Deps } from '@main/app/backend'
import { markLastReadAt } from '@main/domains/papers'
import log from 'electron-log/main'

/**
 * @description 更新条目的最后访问时间并通知文库。记录失败不影响已打开的内容。
 * @param deps 文库与事件依赖。
 * @param paperId 所属条目标识。
 */
export function recordItemAccess(deps: Pick<Deps, 'core' | 'emit'>, paperId: string): void {
  try {
    const lastReadAt = markLastReadAt(deps.core.handle, paperId)
    deps.emit('reading-last-read-changed', { paperId, lastReadAt })
  }
  catch (error) {
    log.warn('记录条目最后访问时间失败', error)
  }
}
