export { stopAnnotatedPdfExports } from './annotatedPdf'
export {
  cancelForFile,
  ensureAttachmentResults,
  type FigureDeps,
  onAttachmentsChanged,
  removeSourceDir,
} from './figures'
export { ensureAttachmentFormulas } from './formulas'
export { installedLayoutFile, requireModels, stopModelDownloads } from './modelAssets'
/**
 * @description 写入提取任务行与翻译页码参数。
 */
export { encodeTranslatePageRanges, hasLatestPartialTranslateDetect, insertTask } from './repos/extractTasks'
/**
 * @description 把提取任务中的 PDF 绝对路径前缀改写到新目录。
 */
export { rewritePdfPathPrefix } from './repos/extractTasks'
/**
 * @description 把提取任务中指定附件的绝对 PDF 路径改写到新位置。
 */
export { rewritePdfPath } from './repos/extractTasks'
export { listFiguresForAttachment } from './repos/figures'
export { listFormulasForAttachment } from './repos/formulas'
export { get as getLayoutBox } from './repos/layoutCache'
export { listReferencesForAttachment } from './repos/references'
// extract 域出口门面：跨域消费的模型装配、任务入队与产物读取面在此收敛，
// 其他域不得深入本域内部模块（pipeline/repos/figures 直引）；版面契约类型在 @shared/lib/layoutModel。
export type { ExtractorService } from './service'
