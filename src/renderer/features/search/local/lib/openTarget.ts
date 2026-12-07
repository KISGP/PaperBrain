/**
 * @description 本地命中打开路由：附件命中按扩展名分流阅读窗与系统打开，论文命中跳列表选中。
 */

import { useUiStore } from '@renderer/store/store'
import { type LibrarySearchItem, type LibrarySearchMatch } from '@shared/search/local/types'
import toast from 'react-hot-toast'

/** 可在阅读窗打开的附件扩展名（其余走系统关联应用）。 */
const READER_EXTS = new Set([
  'pdf',
  'md',
  'markdown',
  'tex',
  'excalidraw',
])

/**
 * @description 跳转选中论文到列表视图并请求定位。
 * @param paperId 论文 id。
 */
export function openPaper(paperId: string): void {
  const ui = useUiStore.getState()
  ui.setView('list')
  ui.setSelId(paperId)
  ui.requestPaperJump(paperId)
}

/**
 * @description 打开一条命中：无附件命中跳论文；附件命中按扩展名分流（PDF 带页码定位）。
 * @param item 命中论文。
 * @param match 命中位置。
 */
export function openMatch(item: LibrarySearchItem, match: LibrarySearchMatch): void {
  if (!match.fileName) {
    openPaper(item.paper.id)
    return
  }
  const ext = match.fileName.split('.').at(-1)?.toLowerCase() ?? ''
  const open = READER_EXTS.has(ext)
    ? window.api.openReader(item.paper.id, match.fileName, ext === 'pdf'
        ? match.page ?? undefined
        : undefined)
    : window.api.openAttachment(item.paper.id, match.fileName)
  void open.catch((error: unknown) => {
    toast.error(`打开命中位置失败：${error instanceof Error
      ? error.message
      : String(error)}`)
  })
}
