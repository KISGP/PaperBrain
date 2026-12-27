/**
 * @description 删除论文编排：阅读标签关闭确认 → 在途任务取消 → 条目删除 → 本机数据与聊天清理 → 字典事件。
 */

import { attachmentsOf, purgeCover } from '@main/domains/attachments'
import { deletePapers as removePapers } from '@main/domains/papers'
import { type Core, type Emitter } from '@main/infra/core'
import { closeTabsForPapers } from '@main/tabs'
import log from 'electron-log/main'

/**
 * @description 删除论文编排依赖：条目删除、在途任务取消与本机数据清理。
 */
export interface DeletePaperDeps {
  core: Core
  emit: Emitter
  download: { cancel: (paperId: string) => void }
  extractor: {
    cancelByPaper: (paperId: string) => void
    purgePaperData: (paperId: string, attachmentIds: string[]) => void
  }
  trans: {
    cancel: (attachmentId: string) => void
    purgeGlossary: (paperId: string) => void
  }
  latex: {
    purgeOverleafDataForPaper: (paperId: string) => void
  }
  agent: {
    deleteChatsForPaper: (paperId: string) => Promise<unknown> | void
  }
}

/**
 * @description 关闭论文阅读标签后删除条目，并清理在途下载、提取和翻译任务、本机数据、Overleaf 记录与绑定聊天会话。
 * @param deps 编排依赖。
 * @param ids 待删除的论文标识。
 * @returns 实际删除的论文数量。
 */
export async function deletePapers(deps: DeletePaperDeps, ids: string[]): Promise<number> {
  if (!ids.length)
    return 0
  if ((await closeTabsForPapers(new Set(ids))) === null)
    throw new Error('已取消删除论文')
  const attachments = new Map<string, string[]>()
  for (const id of ids) {
    deps.download.cancel(id)
    deps.extractor.cancelByPaper(id)
    const files = attachmentsOf(deps.core.handle, id).map(att => String(att.id))
    attachments.set(id, files)
    for (const file of files)
      deps.trans.cancel(file)
  }
  const deleted = removePapers(deps.core, ids)
  if (!deleted.length)
    return 0
  const logger = log.scope('papers')
  logger.info(`论文记录删除完成: count=${deleted.length}`)
  // 主库已提交，单项清理失败不能阻断其余清理或使界面误判删除失败。
  for (const id of deleted) {
    purgeCover(id)
    for (const clean of [
      () => deps.extractor.purgePaperData(id, attachments.get(id)!),
      () => deps.trans.purgeGlossary(id),
      () => deps.latex.purgeOverleafDataForPaper(id),
      () => deps.agent.deleteChatsForPaper(id),
    ]) {
      try {
        await Promise.resolve(clean())
      }
      catch (error) {
        logger.error(`论文删除后清理失败: paper=${id}`, error)
      }
    }
  }
  deps.emit('papers-changed', { added: [], deleted, venueChanged: false })
  return deleted.length
}
