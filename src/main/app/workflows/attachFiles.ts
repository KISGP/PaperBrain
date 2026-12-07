/**
 * @description 附件入库编排：外部文件复制按其结果触发该论文的提取任务补行。
 */

import type { FigureDeps } from '@main/domains/extract'
import type { Core, Emitter } from '@main/infra/core'
import type { Json } from '@main/infra/db/client'
import type { AttachmentSource } from '@shared/types'
import { attachFile } from '@main/domains/attachments'
import { onAttachmentsChanged } from '@main/domains/extract'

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
): Json {
  const result = attachFile(deps.core, paperId, sources, directories, deps.emit)
  if (result && !('error' in result))
    onAttachmentsChanged(deps.figDeps, paperId)
  return result
}
