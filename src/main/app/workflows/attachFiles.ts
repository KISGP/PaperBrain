/**
 * @description 附件入库编排：外部文件复制按其结果触发该论文的提取任务补行。
 */

import { basename } from 'node:path'
import { attachFile, attachmentPathForDrag } from '@main/domains/attachments'
import { type FigureDeps, onAttachmentsChanged } from '@main/domains/extract'
import { type Core, type Emitter } from '@main/infra/core'
import { type AttachmentCopyResult, type AttachmentSource } from '@shared/types'

/**
 * @description 附件入库编排依赖。
 */
export interface AttachFilesDeps {
  core: Core
  emit: Emitter
  figDeps: FigureDeps
}

/**
 * @description 把外部文件加入论文附件夹，并按入库结果触发提取任务补行。
 * @param deps 编排依赖。
 * @param paperId 论文 id。
 * @param sources 待入库的外部文件及附件目标相对路径。
 * @param directories 待创建的附件目录相对路径。
 * @returns 附件服务的即时摘要（排队数、跳过项与目标目录）。
 * @remarks 复制链在后台按论文串行推进；错误结果不触发提取补行。
 */
export function attachFiles(
  deps: AttachFilesDeps,
  paperId: string,
  sources: AttachmentSource[],
  directories: string[],
): AttachmentCopyResult {
  const result = attachFile(deps.core, paperId, sources, directories, deps.emit)
  if (result && !('error' in result))
    onAttachmentsChanged(deps.figDeps, paperId)
  return result
}

/**
 * @description 将附件拖放到其他条目时复制文件，并沿用外部导入的图片引用处理。
 * @param deps 附件入库依赖。
 * @param sourcePaperId 源条目 id。
 * @param sourceName 源附件相对路径。
 * @param targetPaperId 目标条目 id。
 * @param targetFolderName 目标附件目录相对路径，空串表示根目录。
 * @returns 附件服务的即时复制摘要。
 * @remarks 源附件必须已登记；源与目标为同一条目时拒绝复制。
 */
export function copyAttachment(
  deps: AttachFilesDeps,
  sourcePaperId: string,
  sourceName: string,
  targetPaperId: string,
  targetFolderName: string,
): AttachmentCopyResult {
  if (sourcePaperId === targetPaperId)
    throw new Error('同一条目内不能复制附件')
  const sourcePath = attachmentPathForDrag(deps.core, sourcePaperId, sourceName)
  const relativePath = targetFolderName
    ? `${targetFolderName}/${basename(sourceName)}`
    : basename(sourceName)
  return attachFiles(deps, targetPaperId, [
    { sourcePath, relativePath },
  ], [])
}
