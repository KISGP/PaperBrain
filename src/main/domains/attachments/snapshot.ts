import { createHash } from 'node:crypto'
import { lstatSync, readFileSync } from 'node:fs'
import { type Core } from '@main/infra/core'
import { hashFile } from '@main/infra/files/hash'
import { fileFingerprint, physicalIdentity } from '@main/infra/files/version'
import { isRecord } from '@main/infra/records'
import log from 'electron-log/main'

const logger = log.scope('attachment-snapshot')
let publishedHashes = Promise.resolve()
export interface Stamp { name: string, identity: string, version: string, mtime: number, size?: number, hash?: string }
export type Snapshot = Stamp & { id: string }
/**
 * @description 只用支持稳定文件编号且无硬链接的文件推断移动。
 */
export function inspect(path: string, name: string, temporary?: string): Stamp {
  const s = lstatSync(path, { bigint: true })
  if (!s.isFile())
    throw new Error(`附件类型变化：${name}`)
  const stage = temporary && s.nlink === 2n
    ? lstatSync(temporary, { bigint: true, throwIfNoEntry: false })
    : undefined
  const single = s.nlink === 1n || (stage?.ino === s.ino && stage.dev === s.dev && !!s.ino)
  const identity = single && s.ino && (process.platform === 'win32' || s.birthtimeNs > 0n)
    ? physicalIdentity(s)
    : ''
  return {
    name,
    identity,
    version: [s.ino, s.size, s.mtimeNs, s.ctimeNs].join(':'),
    mtime: Number(s.mtimeMs),
    size: !single
      ? undefined
      : Number(s.size),
  }
}

/**
 * @description 读取本机最近一次可信观察，损坏时仅按当前登记路径匹配。
 */
export function readSnapshot(core: Core, key: string): Snapshot[] {
  const row = core.localHandle.raw.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined
  if (!row)
    return []
  try {
    const data: unknown = JSON.parse(row.value)
    if (!Array.isArray(data) || !data.every((s: unknown): s is Snapshot => isRecord(s) && typeof s.id === 'string' && typeof s.name === 'string'
      && typeof s.identity === 'string' && typeof s.version === 'string' && Number.isFinite(s.mtime)
      && (s.size === undefined || (typeof s.size === 'number' && Number.isSafeInteger(s.size) && s.size >= 0))
      && (s.hash === undefined || (typeof s.hash === 'string' && /^[a-f0-9]{64}$/.test(s.hash))))) {
      throw new Error('附件快照格式无效')
    }
    if (process.platform === 'win32') {
      for (const entry of data)
        entry.identity = entry.identity.split(':', 2).join(':')
    }
    return data
  }
  catch (error) {
    logger.warn('忽略损坏的本机附件快照', error)
    return []
  }
}

/**
 * @description 设备观察结果可重建，快照保存失败时保留已经提交的业务事务。
 */
export function saveSnapshot(core: Core, key: string, next: Snapshot[], saved: Snapshot[]): void {
  const value = JSON.stringify(next)
  if (value === JSON.stringify(saved))
    return
  try {
    core.localHandle.raw.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').run(key, value)
  }
  catch (error) {
    logger.warn('本机快照写入失败，保留已提交的附件变化', error)
  }
}

/**
 * @description 在发布返回前记录初始身份，覆盖监听开始前的连续移动。仅排除本次暂存产生的第二个链接。
 */
export function rememberPublished(core: Core, item: string, id: string, path: string, name: string, temporary?: string): void {
  try {
    const file = inspect(path, name, temporary)
    if (file.size && file.size <= 512 * 1024) {
      file.hash = createHash('sha256').update(readFileSync(path)).digest('hex')
      if (inspect(path, name, temporary).version !== file.version)
        return
    }
    const key = `attachment-snapshot:${item}`
    const old = readSnapshot(core, key)
    const next = old.filter(entry => entry.id !== id && entry.name !== name)
    next.push({ ...file, id })
    saveSnapshot(core, key, next, old)
    if (file.size && file.size > 512 * 1024) {
      const fingerprint = fileFingerprint(path)
      publishedHashes = publishedHashes.then(async () => {
        if (!core.localHandle.raw.open || fileFingerprint(path) !== fingerprint)
          return
        const hash = await hashFile(path)
        if (!core.localHandle.raw.open || fileFingerprint(path) !== fingerprint)
          return
        const saved = readSnapshot(core, key)
        const entry = saved.find(s => s.id === id && s.name === name && s.identity === file.identity)
        if (!entry)
          return
        const updated = saved.map(s => s === entry
          ? { ...s, hash }
          : s)
        saveSnapshot(core, key, updated, saved)
      }).catch(error => logger.warn('发布后附件摘要计算失败', error))
    }
  }
  catch (error) {
    logger.warn('发布后附件已变化，等待重新核对', error)
  }
}
