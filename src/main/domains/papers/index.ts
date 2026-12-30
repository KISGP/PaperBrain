/**
 * @description papers 域出口门面：跨域消费的条目取数面与入库服务在此收敛，
 * 其他域不得深入本域内部模块（repos/service 直引）。
 */

export { AttachmentWatcher } from './attachmentWatcher'
export { commands } from './commands'
export { createDuplicateIndex, findDuplicate } from './duplicate'
export { EasyScholarService } from './easyScholar'
export { exportPdfToMarkdown } from './markdown'
export { autoProgressOf, normalizeTrace, scoreAuto, type Trace } from './progress'
export { resolveBulkIds } from './query'
export {
  annotatedPagesOf,
  getAnnotation,
  getReadingTrace,
  listAnnotations,
  markLastReadAt,
  saveReadingTrace,
} from './repos/annotations'

export { allGroups } from './repos/groups'
export {
  addTag,
  allTags,
  getPaper,
  listPapersBrief,
  updatePaperRow,
  userTagIdsOf,
} from './repos/papers'
export { addReadingSeconds, getReadingProgress, readingStatsById } from './repos/reading'
export { addPaper, addPapers, deletePapers, fetchBibtex, findUnreferencedPastedImages, paperFileAnnotations, updatePaper } from './service'
