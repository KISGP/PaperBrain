/**
 * @description Zotero 导入编排：导入完成后为受影响论文补附件提取任务，实际写入时广播字典变更。
 */

import type { FigureDeps } from '@main/domains/extract'
import type { Core, Emitter } from '@main/infra/core'
import type { ZoteroImportResult, ZoteroSelection } from '@shared/zotero'
import { onAttachmentsChanged } from '@main/domains/extract'
import { importZoteroSelection } from '@main/domains/zotero'

/**
 * @description Zotero 导入编排依赖。
 */
export interface ZoteroImportDeps {
  core: Core
  emit: Emitter
  figDeps: FigureDeps
}

/**
 * @description 导入选中的 Zotero 文献，并为受影响论文补附件提取任务。
 * @param deps 编排依赖。
 * @param scanId 扫描令牌。
 * @param selections 选中的文献及附件决策。
 * @returns 导入、合并、跳过与失败计数及受影响论文 id。
 * @remarks 逐条导入进度经 zotero-import-progress 广播；按实际写入（paperIds 非空）广播字典变更。
 */
export async function importZoteroEntries(
  deps: ZoteroImportDeps,
  scanId: string,
  selections: ZoteroSelection[],
): Promise<ZoteroImportResult> {
  const result = await importZoteroSelection(deps.core, scanId, selections, (completed, total, title) =>
    deps.emit('zotero-import-progress', { completed, total, title }))
  for (const paperId of result.paperIds) onAttachmentsChanged(deps.figDeps, paperId)
  // 按实际写入广播:条目级失败时已建论文行同样需要字典刷新,否则 UI 不可见
  if (result.paperIds.length > 0)
    deps.emit('server-changed', null)
  return result
}
