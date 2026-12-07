/**
 * @description 附件磁盘路径唯一构造点：<dataDir>/attachments/<sanitizeId(itemId)>/<relativePath>。
 * 消费方：papers 附件操作、extract 产物落盘、translate 正文定位、canvas 文本附件等；
 * 以 DB 行为源的附件相对路径统一走 attachmentPath（守卫 + 越界校验）。
 */

import type { Core } from '@main/infra/core'
import { isAbsolute, join, relative } from 'node:path'
import { isUnsafePathPart } from '@main/infra/core'
import { hasReservedFileChar, sanitizeId } from '@shared/lib/sanitize'

/**
 * @description 附件根目录 = <dataDir>/attachments。
 */
export function attachmentsRoot(dataDir: string): string {
  return join(dataDir, 'attachments')
}

/**
 * @description 条目附件目录 = attachments/<条目 id 安全串>；id 是唯一定位键。
 * @remarks id 归一后为空时回落 "item"（附件夹名语义）。
 */
export function resolveFolder(core: Core, id: string): string {
  return join(attachmentsRoot(core.dataDir), sanitizeId(id, 'item'))
}

/**
 * @description 图表提取产物的种类目录名（附件目录内的隐藏目录约定）。
 * @param kind 图表种类。
 * @returns `.figure` 或 `.table`。
 */
export function figureKindDirName(kind: 'figure' | 'table'): string {
  return `.${kind}`
}

/**
 * @description 图表资产相对路径 = `.${kind}/<attachmentId>/<file>`：提取落盘、pbimg 读取与同步引擎共用同一布局。
 * @param kind 图表种类。
 * @param attachmentId 来源附件 id。
 * @param file 资产文件名（可含缩略图后缀）。
 * @returns 附件目录内的相对路径（正斜杠分隔，经 attachmentPath 消费）。
 */
export function figureAssetRelPath(kind: 'figure' | 'table', attachmentId: string, file: string): string {
  return `${figureKindDirName(kind)}/${attachmentId}/${file}`
}

/**
 * @description 图表资产的缩略图文件名。
 * @param file 原资产文件名。
 * @returns 追加 .thumb.png 后缀的文件名。
 */
export function figureThumbName(file: string): string {
  return `${file}.thumb.png`
}

/**
 * @description 条目附件文件路径：相对路径守卫 + 存储根越界校验。
 * @param core 存储根与连接。
 * @param id 条目 id。
 * @param fileName 附件根目录内的相对路径（DB 行等不可信来源在此挡下，分隔符为正斜杠）。
 * @returns 绝对路径。
 * @remarks 路径片段非法（含反斜杠、空片段、.. 等）或越出存储根时抛错。
 */
export function attachmentPath(core: Core, id: string, fileName: string): string {
  return attachmentPathIn(core.dataDir, id, fileName)
}

/**
 * @description 条目附件文件路径（存储根直算形态）：供未持有 DbHandle 的进程（检索 worker）使用。
 * @param dataDir 存储根目录。
 * @param id 条目 id。
 * @param fileName 附件根目录内的相对路径（DB 行等不可信来源在此挡下，分隔符为正斜杠）。
 * @returns 绝对路径。
 * @remarks 路径片段非法（含反斜杠、空片段、.. 等）或越出存储根时抛错。
 */
export function attachmentPathIn(dataDir: string, id: string, fileName: string): string {
  const parts = fileName.split('/')
  if (
    !fileName
    || fileName.includes('\\')
    || parts.some(part => isUnsafePathPart(part) || hasReservedFileChar(part))
  ) {
    throw new Error(`非法附件路径: ${fileName}`)
  }
  const p = join(attachmentsRoot(dataDir), sanitizeId(id, 'item'), ...parts)
  const rel = relative(dataDir, p)
  if (rel.startsWith('..') || isAbsolute(rel))
    throw new Error('越界路径')
  return p
}
