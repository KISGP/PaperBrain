import { lstatSync, unlinkSync } from 'node:fs'
import { extname } from 'node:path'
import { type Core } from '@main/infra/core'
import { checkDraft, commitDocument, documentOwner } from '@main/infra/documentFiles'
import { fileFingerprint, fileVersion } from '@main/infra/files/version'
import { isStorageFrozen } from '@main/infra/freeze'
import log from 'electron-log/main'
import { checkedPath, recoverMutation, removeAttachmentContentOnDisk, replaceDownloadedPdf, updateAttachmentContent } from './mutations'
import { createNamedAttachment } from './naming'
import { reconcileAttachments } from './reconcile'
import { getAttachmentByItem, insertAttachment, paperExists } from './repos'
import { rememberPublished } from './snapshot'

const logger = log.scope('attachment-writes')

/**
 * @description 写入准备时的附件身份和磁盘版本。
 */
export interface AttachmentTarget {
  paperId: string
  fileName: string
  attachmentId: string | null
  version: string | null
}

/**
 * @description 写入准备前统一核对外部变化，记录目标的当前身份和版本。
 * @returns 可用于异步操作完成后复核的目标。
 */
export function captureAttachmentTarget(core: Core, paperId: string, fileName: string): AttachmentTarget {
  reconcileAttachments(core, paperId, 'write')
  const path = checkedPath(core, paperId, fileName)
  const stat = lstatSync(path, { throwIfNoEntry: false })
  if (stat && !stat.isFile())
    throw new Error('目标不是普通附件文件')
  const row = getAttachmentByItem(core.handle, paperId, fileName)
  if (stat && !row)
    throw new Error('目标文件尚未登记，请稍后重试')
  return {
    paperId,
    fileName,
    attachmentId: row?.id ?? null,
    version: stat
      ? fileVersion(path)
      : null,
  }
}

/**
 * @description 目标在准备期间发生移动、替换或写入时拒绝继续。
 */
export function assertAttachmentTarget(core: Core, target: AttachmentTarget): void {
  const current = captureAttachmentTarget(core, target.paperId, target.fileName)
  if (current.attachmentId !== target.attachmentId || current.version !== target.version)
    throw new Error('准备期间附件已变化，请重试')
}

/**
 * @description 接管并清理完整暂存文件，统一复核身份、草稿与磁盘版本。
 * @param core 存储上下文。
 * @param target 准备时捕获的目标。
 * @param draft 已完成的暂存文件。
 * @param intent 更新保留身份，恢复要求已登记且缺失，替换 PDF 切换身份，创建要求目标未登记且不存在。
 * @param options 新附件的主附件选项。
 */
export function commitAttachmentDraft(
  core: Core,
  target: AttachmentTarget,
  draft: string,
  intent: 'create' | 'restore' | 'update' | 'replace',
  options?: { isMain?: boolean },
): void {
  const fingerprint = fileFingerprint(draft)
  if (!fingerprint || fingerprint === fileFingerprint(checkedPath(core, target.paperId, target.fileName)))
    throw new Error('附件暂存文件无效')
  try {
    commitDraft(core, target, draft, intent, options)
  }
  finally {
    try {
      if (fileFingerprint(draft) === fingerprint)
        unlinkSync(draft)
    }
    catch (error) {
      logger.warn(`附件暂存清理失败：${draft}`, error)
    }
  }
}

/**
 * @description 根据操作语义复核并提交附件暂存文件。
 */
function commitDraft(
  core: Core,
  target: AttachmentTarget,
  draft: string,
  intent: 'create' | 'restore' | 'update' | 'replace',
  options?: { isMain?: boolean },
): void {
  assertAttachmentTarget(core, target)
  const { paperId, fileName, attachmentId, version } = target
  const path = checkedPath(core, paperId, fileName)
  checkDraft(path)
  if (intent === 'create' && (attachmentId || version !== null))
    throw new Error('同名附件已存在')
  if (intent === 'restore' && (!attachmentId || version !== null))
    throw new Error('仅可恢复已登记且缺失的附件')
  if (intent === 'update' && attachmentId && version === null)
    throw new Error('附件内容已缺失，请明确恢复后重试')
  if (!attachmentId) {
    if (intent !== 'create' || version !== null)
      throw new Error('目标附件尚未登记')
    createNamedAttachment(core, paperId, fileName, { temporary: draft }, { ...options, exact: true })
    return
  }
  if (intent === 'replace') {
    if (!/\.pdf$/i.test(fileName))
      throw new Error('仅支持替换 PDF 附件')
    const row = getAttachmentByItem(core.handle, paperId, fileName)!
    replaceDownloadedPdf(core, paperId, fileName, row, draft)
    return
  }
  updateAttachmentContent(core, paperId, fileName, attachmentId, version, draft)
}

/**
 * @description 编辑器保存自己的文本，保留内容冲突反馈并阻止写入已迁移的路径。
 */
export function saveAttachmentText(core: Core, paperId: string, fileName: string, content: string, expected: string): string | null {
  const moves = reconcileAttachments(core, paperId, 'write')
  if (moves.some(move => move.from === fileName || move.to === fileName))
    throw new Error('附件路径已变化，请重新打开文档')
  const path = checkedPath(core, paperId, fileName)
  const row = getAttachmentByItem(core.handle, paperId, fileName)
  const owner = documentOwner(path)
  if (!row || (owner?.attachmentId && owner.attachmentId !== row.id))
    throw new Error('附件归属已变化')
  const latest = commitDocument(path, content, expected)
  if (latest === null)
    rememberPublished(core, paperId, row.id, path, fileName)
  return latest
}

/**
 * @description 登记已由导入流程放置的普通文件，不覆盖已有登记。
 */
export function registerExistingAttachment(core: Core, paperId: string, fileName: string): void {
  if (isStorageFrozen() || !paperExists(core.handle, paperId))
    throw new Error('论文不存在')
  recoverMutation(core, paperId)
  const path = checkedPath(core, paperId, fileName)
  checkDraft(path)
  if (!lstatSync(path).isFile() || getAttachmentByItem(core.handle, paperId, fileName))
    throw new Error('附件不可登记')
  const version = fileVersion(path)
  const row = core.handle.raw.transaction(() => {
    const inserted = insertAttachment(core.handle, paperId, extname(fileName).slice(1).toLowerCase(), fileName)
    if (fileVersion(path) !== version)
      throw new Error('登记期间附件已变化')
    return inserted
  })()
  rememberPublished(core, paperId, String(row.id), path, fileName)
}

/**
 * @description 同步裁决仅移除内容，保留附件登记与现有同步关联。
 */
export function removeAttachmentContent(core: Core, target: AttachmentTarget): void {
  assertAttachmentTarget(core, target)
  if (!target.attachmentId || !target.version)
    throw new Error('附件内容不存在')
  removeAttachmentContentOnDisk(core, target.paperId, target.fileName, target.attachmentId, target.version)
}
