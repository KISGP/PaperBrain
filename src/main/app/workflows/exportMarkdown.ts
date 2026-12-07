/**
 * @description PDF 转 Markdown 编排：导出前等待该附件的图表与公式产物就绪。
 */

import { type FigureDeps } from '@main/domains/extract'
import { exportPdfToMarkdown } from '@main/domains/papers'
import { type Core } from '@main/infra/core'

/**
 * @description 导出编排依赖：论文存储上下文与图表提取业务依赖。
 */
export interface ExportMarkdownDeps {
  core: Core
  figDeps: FigureDeps
}

/**
 * @description 把 PDF 文本层、公式、参考文献与既有裁剪图表导出为附件 Markdown。
 * @param deps 编排依赖。
 * @param paperId 论文 id。
 * @param attachmentId PDF 附件 id。
 * @returns 新建的 Markdown 附件文件名。
 * @remarks 缺少图表或公式产物时等待现有提取任务完成。
 */
export function exportMarkdown(
  deps: ExportMarkdownDeps,
  paperId: string,
  attachmentId: string,
): Promise<{ fileName: string }> {
  return exportPdfToMarkdown(deps.core, deps.figDeps, paperId, attachmentId)
}
