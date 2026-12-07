/**
 * @description extract 域出口门面：跨域消费的模型装配、任务入队与产物读取面在此收敛，
 */

export type { AttachmentFiles } from './attachmentFiles'
export { commands } from './commands'
export { DetectPool } from './detectPool'
export { createRunner, repair, resolveFigureFilePath, startExtraction, stopRepair } from './figures'
export { createPaperTextSource } from './paperText'
export { activeFigures, hasFiguresTaskForPaper } from './repos/extractTasks'
export { listFigures } from './repos/figures'
export { listFormulas } from './repos/formulas'
export type { ExtractResult, PageLayoutResult } from './service'
export { ExtractorService } from './service'
// 其他域不得深入本域内部模块（pipeline/repos/figures 直引）；版面契约类型在 @shared/lib/layoutModel。

export { stopAnnotatedPdfExports } from '@main/domains/extract/annotatedPdf'

export {
  cancelForFile,
  ensureAttachmentResults,
  type FigureDeps,
  onAttachmentsChanged,
  readFiguresForMarkdown,
  removeSourceDir,
} from '@main/domains/extract/figures'
export { ensureAttachmentFormulas } from '@main/domains/extract/formulas'
export { installedLayoutFile, requireModels, stopModelDownloads } from '@main/domains/extract/modelAssets'

/**
 * @description 写入提取任务行与翻译页码参数。
 */
export { encodeTranslatePageRanges, hasLatestPartialTranslateDetect, insertTask } from '@main/domains/extract/repos/extractTasks'
/**
 * @description 把提取任务中的 PDF 绝对路径前缀改写到新目录。
 */
export { rewritePdfPathPrefix } from '@main/domains/extract/repos/extractTasks'
/**
 * @description 把提取任务中指定附件的绝对 PDF 路径改写到新位置。
 */
export { rewritePdfPath } from '@main/domains/extract/repos/extractTasks'
export { listFormulasForAttachment } from '@main/domains/extract/repos/formulas'
export { get as getLayoutBox } from '@main/domains/extract/repos/layoutCache'
export { listReferencesForAttachment } from '@main/domains/extract/repos/references'
