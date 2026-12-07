/**
 * @description LaTeX 工作区变更编排：工作区创建/复制/移动/导入后的附件清单刷新与提取任务补行。
 */

import type { FigureDeps } from '@main/domains/extract'
import type { Core, Emitter } from '@main/infra/core'
import type { LatexImportEntry, LatexImportResolution, LatexImportResult } from '@shared/types'
import { onAttachmentsChanged } from '@main/domains/extract'
import { copyWorkspaceEntry, createProject, importWorkspaceEntries } from '@main/domains/latex'

/**
 * @description LaTeX 工作区变更编排依赖。
 */
export interface LatexAttachmentsDeps {
  core: Core
  emit: Emitter
  figDeps: FigureDeps
}

/**
 * @description 创建 LaTeX 项目目录并广播附件清单变更。
 * @param deps 编排依赖。
 * @param paperId 论文 id。
 * @returns 新项目目录名与入口文件名。
 * @remarks 新项目不含 PDF 附件，不补提取任务。
 */
export function createLatexProject(
  deps: LatexAttachmentsDeps,
  paperId: string,
): { directory: string, fileName: string } {
  const result = createProject(deps.core, paperId)
  deps.emit('attachments-changed', { paperId })
  return result
}

/**
 * @description 复制工作区条目后补提取任务并广播附件清单变更。
 * @param deps 编排依赖。
 * @param paperId 论文 id。
 * @param workspaceRoot 工作区根目录（相对附件目录）。
 * @param sourcePath 源条目路径。
 * @param targetDirectory 目标目录。
 * @returns 复制结果，含新条目路径。
 */
export async function copyLatexWorkspaceEntry(
  deps: LatexAttachmentsDeps,
  paperId: string,
  workspaceRoot: string,
  sourcePath: string,
  targetDirectory: string,
): Promise<{ path: string }> {
  const result = await copyWorkspaceEntry(
    deps.core,
    paperId,
    workspaceRoot,
    sourcePath,
    targetDirectory,
  )
  onAttachmentsChanged(deps.figDeps, paperId)
  deps.emit('attachments-changed', { paperId })
  return result
}

/**
 * @description 导入工作区条目，有实际导入时补提取任务并广播附件清单变更。
 * @param deps 编排依赖。
 * @param paperId 论文 id。
 * @param workspaceRoot 工作区根目录（相对附件目录）。
 * @param targetDirectory 目标目录。
 * @param entries 待导入条目。
 * @param resolution 同名冲突的处理方式；缺省时返回冲突清单等待选择。
 * @returns 导入结果，含已导入路径、跳过项与冲突清单。
 * @remarks 全部跳过或仅返回冲突清单时不触发附件副作用。
 */
export async function importLatexWorkspaceEntries(
  deps: LatexAttachmentsDeps,
  paperId: string,
  workspaceRoot: string,
  targetDirectory: string,
  entries: LatexImportEntry[],
  resolution?: LatexImportResolution,
): Promise<LatexImportResult> {
  const result = await importWorkspaceEntries(
    deps.core,
    paperId,
    workspaceRoot,
    targetDirectory,
    entries,
    deps.emit,
    resolution,
  )
  if (result.imported.length > 0) {
    onAttachmentsChanged(deps.figDeps, paperId)
    deps.emit('attachments-changed', { paperId })
  }
  return result
}

/**
 * @description 工作区条目移动完成后广播附件清单变更并补提取任务。
 * @param deps 编排依赖。
 * @param paperId 论文 id。
 * @remarks 移动可能改变 PDF 附件的相对路径，渲染层刷新与提取补行都需触发。
 */
export function notifyLatexWorkspaceMoved(
  deps: LatexAttachmentsDeps,
  paperId: string,
): void {
  deps.emit('attachments-changed', { paperId })
  onAttachmentsChanged(deps.figDeps, paperId)
}
