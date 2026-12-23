import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import log from 'electron-log/main'
import { type Core } from './core'
import { fileVersion } from './fileVersion'

/**
 * @description 流式计算本地附件摘要。
 * @param path 本机附件路径。
 * @returns 小写十六进制摘要。
 */
export async function hashFile(path: string): Promise<string> {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer)
  return hash.digest('hex')
}

/**
 * @description 按附件身份缓存本机已校验版本的摘要，不把同步共同基线当成本机版本。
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
