/**
 * @description 附件域出口门面：附件文件业务与副作用编排在此收敛，其他域消费不深入本域内部模块。
 */

export { setAttachmentCleanup } from './cleanup'
export { commands } from './commands'
export { purgeCover, scheduleCoverCleanup, stopCoverCleanup } from './coverCache'
export { attachmentHash } from './hashCache'
export { attachFile } from './import'
export { checkedPath, ensureAttachmentParent, mutationActive } from './mutations'
export { deleteAttachment, deleteAttachmentFolder, moveAttachment, moveAttachmentFolder, renameAttachment, renameAttachmentFolder } from './operations'
export { iteratePastedImageReferences, resolvePastedImage, savePastedImage } from './pastedImages'
export { createEmptyAttachment, observeAttachmentMoves, reconcileAttachments } from './reconcile'
export {
  attachmentPathForDrag,
  createTextAttachment,
  DEFAULT_CANVAS_NAME,
  EMPTY_SCENE,
  listAttachments,
  openAttachment,
  preparePdfDownload,
  readablePaperPdf,
  readPdf,
  readText,
  repairAttachments,
  resolveAttachmentDrag,
  revealAttachment,
  setMainAttachment,
  writeText,
} from './service'

export { type AttachmentDeps } from './types'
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
