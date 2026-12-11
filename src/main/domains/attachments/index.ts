/**
 * @description 附件域出口门面：附件文件业务与副作用编排在此收敛，其他域消费不深入本域内部模块。
 */

export { commands } from './commands'
export {
  allAttachments,
  attachmentsByFileName,
  attachmentsOf,
  defaultPdfAttachment,
  deleteAttachmentFolderRows,
  deleteAttachmentRow,
  firstPdfAttachment,
  getAttachment,
  getAttachmentByItem,
  getMainAttachment,
  insertAttachment,
  listAttachmentRows,
  renameAttachmentFolderRows,
  renameAttachmentRow,
  switchMainAttachment,
} from '@main/domains/attachments/repos'

export {
  attachFile,
  type AttachmentDeps,
  attachmentPathForDrag,
  createCanvas,
  createNote,
  createWhiteboard,
  DEFAULT_CANVAS_NAME,
  deleteAttachment,
  deleteAttachmentFolder,
  EMPTY_SCENE,
  listAttachments,
  moveAttachment,
  moveAttachmentFolder,
  openAttachment,
  readPdf,
  readText,
  renameAttachment,
  renameAttachmentFolder,
  repairAttachments,
  replacePdf,
  resolveAttachmentDrag,
  revealAttachment,
  setMainAttachment,
  writeText,
} from '@main/domains/attachments/service'
