/**
 * @description 删除论文编排：阅读标签关闭确认 → 在途任务取消 → 条目删除 → 本机数据与聊天清理 → 字典事件。
 */

import { attachmentsOf } from '@main/domains/attachments'
import { deletePaper as papersDeletePaper } from '@main/domains/papers'
import { type Core, type Emitter } from '@main/infra/core'
import { closeTabsForPaper } from '@main/tabs'
import log from 'electron-log/main'

/**
 * @description 删除论文编排依赖：条目删除、在途任务取消与本机数据清理。
 */
export interface DeletePaperDeps {
  core: Core
  emit: Emitter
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
    deleteChatsForPaper: (paperId: string) => void
  }
}

/**
 * @description 关闭论文阅读标签后删除条目，并清理在途提取/翻译任务、本机数据、Overleaf 记录与绑定聊天会话。
 * @param deps 编排依赖。
 * @param paperId 论文 id。
 * @returns 条目行实际删除时为真；条目不存在时为假。
 * @remarks 顺序不可调整：关闭标签确认最先（取消时抛错且不产生删除副作用），随后才取消在途任务与删除条目；本机清理与聊天删除只在行删除成功后执行，字典变更最后广播。
 */
export async function deletePaper(deps: DeletePaperDeps, paperId: string): Promise<boolean> {
  // 承载先关：确认未保存源码后再删除条目。
  if ((await closeTabsForPaper(paperId)) === null)
    throw new Error('已取消删除论文')
  // 在途工作再收：提取任务（运行中杀槽/排队行置 cancelled）与进行中翻译（检测桥/编排中止）
  deps.extractor.cancelByPaper(paperId)
  const attachmentIds: string[] = []
  for (const att of attachmentsOf(deps.core.handle, paperId)) {
    attachmentIds.push(String(att.id))
    deps.trans.cancel(String(att.id))
  }
  const gone = papersDeletePaper(deps.core, paperId)
  if (gone) {
    log.scope('papers').info(`论文记录删除完成: paper=${paperId} count=1`)
    // 本机表随删（extract_tasks/layout_page_cache/paper_glossary 跨库无 FK 级联，遗漏由启动清扫兜底）
    deps.extractor.purgePaperData(paperId, attachmentIds)
    deps.trans.purgeGlossary(paperId)
    deps.latex.purgeOverleafDataForPaper(paperId)
    // 论文绑定聊天会话随删（chats.sqlite 级联 + 内存映射弃置；孤儿由 agent 启动对账兜底）
    deps.agent.deleteChatsForPaper(paperId)
    deps.emit('server-changed', null)
  }
  return gone
}
