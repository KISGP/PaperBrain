import { logger } from '@renderer/lib/logger'

/**
 * @description 统一接收当前条目的磁盘事件，窗口重新聚焦时复核未收到的变化。
 */
export function watchDocument(paperId: string, fileName: string, refresh: (checkedVersion?: string) => void): () => void {
  let disposed = false
  let sequence = 0
  const onFocus = (): void => {
    const token = ++sequence
    void window.api.attachmentVersion(paperId, fileName).then((version) => {
      if (!disposed && token === sequence && version !== null)
        refresh(version)
    }).catch(error => logger().warn('[document] 聚焦时核对附件失败', error))
  }
  const stop = window.api.on('attachments-changed', ({ payload }) => {
    if (payload?.paperId && payload.paperId !== paperId)
      return
    sequence++
    if (payload?.moves?.some(move => move.from === fileName))
      return
    if (!payload?.fileNames?.length || payload.fileNames.includes(fileName))
      refresh()
  })
  window.addEventListener('focus', onFocus)
  return () => {
    disposed = true
    window.removeEventListener('focus', onFocus)
    stop()
  }
}

/**
 * @description 只向主进程报告脏状态变化，编辑内容和撤销历史留在当前视图。
 */
export function reportDocumentState(paperId: string, fileName: string, state: 'clean' | 'dirty' | 'release'): void {
  void window.api.documentState(paperId, fileName, state).then((ok) => {
    if (!ok && state !== 'release')
      logger().warn('[document] 编辑归属已变化', fileName)
  }).catch(error => logger().error('[document] 更新编辑状态失败', error))
}
