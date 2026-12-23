import { type Core } from '@main/infra/core'
import { writeDurably } from '@main/infra/db/durability'
import { isRecord } from '@main/infra/records'
import log from 'electron-log/main'
import { getAttachment } from './repos'

const logger = log.scope('attachment-cleanup')
const prefix = 'attachment-cleanup:'
const handlers = new WeakMap<Core, (paperId: string, attachmentId: string) => void>()

/**
 * @description 注册跨域清理端口，并重试此前尚未完成的本机清理。
 */
export function setAttachmentCleanup(core: Core, cleanup: (paperId: string, attachmentId: string) => void): void {
  handlers.set(core, cleanup)
  retryAttachmentCleanup(core)
}

/**
 * @description 在清除附件恢复记录前持久化已删除身份的本机清理任务。
 */
export function queueRemovedAttachments(core: Core, paperId: string, ids: string[]): void {
  const removed = ids.filter(id => !getAttachment(core.handle, id))
  if (!removed.length)
    return
  const db = core.localHandle.raw
  writeDurably(core.localHandle, () => db.transaction(() => {
    const insert = db.prepare('INSERT INTO settings(key,value) VALUES (?,?) ON CONFLICT(key) DO NOTHING')
    for (const id of removed)
      insert.run(prefix + id, JSON.stringify({ paperId, id }))
  })())
  retryAttachmentCleanup(core)
}

/**
 * @description 仅清理仍未登记的身份，失败时保留任务供下次重试。
 */
function retryAttachmentCleanup(core: Core): void {
  const cleanup = handlers.get(core)
  if (!cleanup)
    return
  const db = core.localHandle.raw
  const rows = db.prepare('SELECT key,value FROM settings WHERE key LIKE ?').all(`${prefix}%`) as Array<{ key: string, value: string }>
  for (const row of rows) {
    try {
      const value: unknown = JSON.parse(row.value)
      if (!isRecord(value) || typeof value.paperId !== 'string' || typeof value.id !== 'string'
        || !value.id || /[\\/]/.test(value.id) || row.key !== prefix + value.id || !value.paperId) {
        throw new Error('附件清理记录无效')
      }
      if (!getAttachment(core.handle, value.id))
        cleanup(value.paperId, value.id)
      writeDurably(core.localHandle, () => db.prepare('DELETE FROM settings WHERE key=?').run(row.key))
    }
    catch (error) {
      logger.warn('附件本机数据清理未完成', row.key, error)
    }
  }
}
