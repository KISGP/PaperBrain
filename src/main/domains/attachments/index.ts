/**
 * @description 附件域出口门面：附件文件业务与副作用编排在此收敛，其他域消费不深入本域内部模块。
 */

export { commands } from './commands'
export { purgeCover, scheduleCoverCleanup, stopCoverCleanup } from './coverCache'
export { checkedPath, mutationActive } from './mutations'
export { createEmptyAttachment, observeAttachmentMoves, reconcileAttachments } from './reconcile'
export { isImageReferenceDocument } from '@main/domains/attachments/markdownImageRefs'
export { commitStagedAttachment, copyNamedAttachment, createNamedAttachment, numberedAttachmentName, publishExclusive } from '@main/domains/attachments/naming'
export {
  allAttachments,
  attachmentsByFileName,
  attachmentsOf,
  defaultPdfAttachment,
  deleteAttachmentRow,
  firstPdfAttachment,
  getAttachment,
  getAttachmentByItem,
  getMainAttachment,
  insertAttachment,
  listAttachmentRows,
  pdfRepairBatch,
  renameAttachmentRow,
  switchMainAttachment,
} from '@main/domains/attachments/repos'

export {
  attachFile,
  type AttachmentDeps,
  attachmentPathForDrag,
  createTextAttachment,
  DEFAULT_CANVAS_NAME,
  deleteAttachment,
  deleteAttachmentFolder,
  EMPTY_SCENE,
  iteratePastedImageReferences,
  listAttachments,
  moveAttachment,
  moveAttachmentFolder,
  openAttachment,
  preparePdfDownload,
  readablePaperPdf,
  readPdf,
  readText,
  renameAttachment,
  renameAttachmentFolder,
  repairAttachments,
  resolveAttachmentDrag,
  resolvePastedImage,
  revealAttachment,
  savePastedImage,
  setMainAttachment,
  writeText,
} from '@main/domains/attachments/service'
