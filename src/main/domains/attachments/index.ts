/**
 * @description 附件域出口门面：附件文件业务与副作用编排在此收敛，其他域消费不深入本域内部模块。
 */

export { setAttachmentCleanup } from './cleanup'
export { commands } from './commands'
export { purgeCover, scheduleCoverCleanup, stopCoverCleanup } from './coverCache'
export { attachmentHash } from './hashCache'
export { checkedPath, ensureAttachmentParent, mutationActive } from './mutations'
export { createEmptyAttachment, observeAttachmentMoves, reconcileAttachments } from './reconcile'
export { assertAttachmentTarget, type AttachmentTarget, captureAttachmentTarget, commitAttachmentDraft, registerExistingAttachment, removeAttachmentContent, saveAttachmentText } from './writes'
export { isImageReferenceDocument } from '@main/domains/attachments/markdownImageRefs'
export { copyNamedAttachment, createNamedAttachment, numberedAttachmentName } from '@main/domains/attachments/naming'
export {
  allAttachments,
  attachmentsByFileName,
  attachmentsOf,
  defaultPdfAttachment,
  firstPdfAttachment,
  getAttachment,
  getAttachmentByItem,
  getMainAttachment,
  listAttachmentRows,
  pdfRepairBatch,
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
