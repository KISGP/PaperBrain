import { type Core } from '@main/infra/core'
import { hashFile } from '@main/infra/files/hash'
import { fileVersion } from '@main/infra/files/version'
import log from 'electron-log/main'

/**
 * @description 按附件身份缓存本机已校验版本的摘要。
 * @remarks 本机缓存不代表同步共同基准。
 */
export async function attachmentHash(core: Core, id: string, path: string, force = false): Promise<string> {
  const version = fileVersion(path)
  const key = `attachment-hash:${id}`
  const db = core.localHandle.raw
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined
  if (row && typeof row.value === 'string' && !force) {
    const [previous, hash] = row.value.split('|')
    if (previous === version && hash && /^[a-f0-9]{64}$/.test(hash))
      return hash
    if (!hash || !/^[a-f0-9]{64}$/.test(hash))
      log.scope('attachments').warn('本地附件摘要无效，重新计算', id)
  }
  const hash = await hashFile(path)
  if (fileVersion(path) !== version)
    throw new Error('计算摘要期间附件发生变化，请重试')
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value')
    .run(key, `${version}|${hash}`)
  return hash
}
