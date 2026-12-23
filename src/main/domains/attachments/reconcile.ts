import { createHash, randomUUID } from 'node:crypto'
import { lstatSync, readdirSync, readFileSync } from 'node:fs'
import { extname, join } from 'node:path'
import { type Core, type Emitter } from '@main/infra/core'
import { checkDraft, documentOwner, remapDocuments } from '@main/infra/documentFiles'
import { hashFile } from '@main/infra/files/hash'
import { isStorageFrozen } from '@main/infra/freeze'
import { attachmentPath, resolveFolder } from '@main/infra/paths'
import { isPastedImageFileName, PASTED_IMAGE_FOLDER } from '@shared/lib/markdownImages'
import log from 'electron-log/main'
import { checkedPath, mutationActive, recoverMutation, replaceMissingAttachment } from './mutations'
import { createNamedAttachment } from './naming'
import { getAttachmentByItem, insertAttachment, listAttachmentRows, paperExists, renameAttachmentRow } from './repos'
import { inspect, readSnapshot, saveSnapshot, type Snapshot, type Stamp } from './snapshot'

const logger = log.scope('attachment-reconcile')
interface Move { from: string, to: string, id: string }
const queued = new WeakMap<Core, Map<string, Map<string, Stamp>>>()
const retries = new WeakMap<Core, Map<string, { timer?: NodeJS.Timeout, attempt: number }>>()
const checks = new WeakMap<Core, Map<string, Promise<Move[]>>>()

/**
 * @description 同一条目的聚焦查询共享一轮扫描，写操作始终即时核对。
 */
export function reconcileOnFocus(core: Core, item: string): Promise<Move[]> {
  const pending = checks.get(core) ?? new Map<string, Promise<Move[]>>()
  checks.set(core, pending)
  const existing = pending.get(item)
  if (existing)
    return existing
  const work = new Promise<Move[]>((resolve) => {
    setImmediate(() => {
      pending.delete(item)
      resolve(core.handle.raw.open
        ? reconcileAttachments(core, item)
        : [])
    })
  })
  pending.set(item, work)
  return work
}

/**
 * @description 短暂锁定或外部连续改写时按条目合并重试，持续不可用时等待下一次访问。
 */
function retry(core: Core, item: string): void {
  const jobs = retries.get(core) ?? new Map<string, { timer?: NodeJS.Timeout, attempt: number }>()
  retries.set(core, jobs)
  const job = jobs.get(item) ?? { attempt: 0 }
  if (job.timer || job.attempt >= 4)
    return
  jobs.set(item, job)
  job.timer = setTimeout(() => {
    job.timer = undefined
    if (core.handle.raw.open && core.localHandle.raw.open && !isStorageFrozen())
      reconcileAttachments(core, item)
  }, 250 * 2 ** job.attempt++).unref()
}

const listeners = new WeakMap<Core, Emitter>()

/**
 * @description 列表和聚焦补扫可能早于监听事件，发现移动时直接通知，避免漏报或延迟重放。
 */
export function observeAttachmentMoves(core: Core, emit: Emitter): () => void {
  listeners.set(core, emit)
  return () => {
    if (listeners.get(core) === emit) {
      listeners.delete(core)
      for (const job of retries.get(core)?.values() ?? [])
        clearTimeout(job.timer)
      retries.delete(core)
      queued.get(core)?.clear()
    }
  }
}

/**
 * @description 明确新建使用新身份，排他创建成功后才在同一事务内替换缺失登记。
 */
export function createEmptyAttachment(core: Core, item: string, name: string): string | undefined {
  if (isStorageFrozen() || !paperExists(core.handle, item))
    throw new Error('附件存储不可用')
  reconcileAttachments(core, item, 'write')
  const path = checkedPath(core, item, name)
  if (lstatSync(path, { throwIfNoEntry: false }))
    throw new Error(`已存在同名文件或文件夹：${name}`)
  checkDraft(path)
  const old = getAttachmentByItem(core.handle, item, name)
  if (!old) {
    createNamedAttachment(core, item, name, { text: '' }, { exact: true })
    reconcileAttachments(core, item)
    return
  }
  replaceMissingAttachment(core, item, name, old)
  reconcileAttachments(core, item)
  return old.id
}

/**
 * @description 跳过隐藏项和链接，遇到不完整扫描时放弃本轮身份推断。
 */
function scan(core: Core, item: string): Stamp[] {
  const folder = resolveFolder(core, item)
  if (!lstatSync(folder, { throwIfNoEntry: false })?.isDirectory())
    return []
  const files: Stamp[] = []
  const visit = (dir: string, prefix: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isSymbolicLink())
        continue
      if (entry.name.startsWith('.') && (prefix || !entry.isDirectory() || entry.name !== PASTED_IMAGE_FOLDER))
        continue
      if (prefix === `${PASTED_IMAGE_FOLDER}/` && (!entry.isFile() || !isPastedImageFileName(entry.name)))
        continue
      const name = prefix + entry.name
      if (entry.isDirectory()) {
        visit(join(dir, entry.name), `${name}/`)
      }
      else if (entry.isFile()) {
        let path: string
        try {
          path = attachmentPath(core, item, name)
        }
        catch (error) {
          logger.warn('忽略非法附件路径', error)
          continue
        }
        files.push(inspect(path, name))
      }
    }
  }
  visit(folder, '')
  return files.sort((a, b) => a.mtime - b.mtime || a.name.localeCompare(b.name))
}

let hashing = Promise.resolve()

/**
 * @description 小文件在有限预算内直接核对，大文件串行流式读取。复核后才发布，晚到的摘要不写入新版本。
 */
function prepareHashes(core: Core, item: string, files: Stamp[], old: Snapshot[], ready?: Map<string, Stamp>): void {
  const previous = new Map(old.map(s => [s.name, s]))
  let budget = 512 * 1024
  const later: Stamp[] = []
  for (const file of files) {
    if (!file.size)
      continue
    const prior = ready?.get(file.name) ?? previous.get(file.name)
    if (prior?.version === file.version && prior.identity === file.identity && prior.hash) {
      file.hash = prior.hash
      continue
    }
    if (file.size > budget) {
      later.push(file)
      continue
    }
    budget -= file.size
    const path = attachmentPath(core, item, file.name)
    file.hash = createHash('sha256').update(readFileSync(path)).digest('hex')
    if (inspect(path, file.name).version !== file.version)
      throw new Error('计算摘要期间附件已变化')
  }
  if (!later.length || ready)
    return
  const jobs = queued.get(core) ?? new Map<string, Map<string, Stamp>>()
  queued.set(core, jobs)
  const active = jobs.get(item)
  const pending = active ?? new Map<string, Stamp>()
  for (const file of later)
    pending.set(file.name, file)
  if (active)
    return
  jobs.set(item, pending)
  hashing = hashing.then(async () => {
    const ready = new Map<string, Stamp>()
    for (const file of pending.values()) {
      pending.delete(file.name)
      if (ready.get(file.name)?.version === file.version)
        continue
      if (jobs.get(item) !== pending || !core.localHandle.raw.open || isStorageFrozen())
        return
      const path = attachmentPath(core, item, file.name)
      try {
        if (inspect(path, file.name).version !== file.version)
          continue
        const hash = await hashFile(path)
        if (inspect(path, file.name).version === file.version)
          ready.set(file.name, { ...file, hash })
      }
      catch (error) {
        logger.warn('附件摘要暂不可用', error)
      }
    }
    if (jobs.get(item) === pending && core.localHandle.raw.open && !isStorageFrozen())
      reconcileAttachments(core, item, 'read', ready)
  }).catch(error => logger.warn('后台附件核对失败', error)).finally(() => {
    if (jobs.get(item) === pending)
      jobs.delete(item)
  })
}

/**
 * @description 同内容存在多个来源或目标时不猜测移动关系。
 */
function uniqueHashes(files: Stamp[]): Map<string, string> {
  const result = new Map<string, string>()
  for (const file of files) {
    if (file.hash && file.size) {
      result.set(file.hash, result.has(file.hash)
        ? ''
        : file.name)
    }
  }
  return result
}

/**
 * @description 先匹配唯一的物理身份，允许成组交换路径，拒绝占用未迁移的登记。
 */
export function matchAttachmentMoves(rows: Map<string, string>, old: Snapshot[], files: Stamp[]): Move[] {
  const targets = new Map<string, string>()
  const seen = new Set<string>()
  for (const file of files) {
    if (file.identity) {
      targets.set(file.identity, targets.has(file.identity)
        ? ''
        : file.name)
    }
  }
  const candidates = new Map<string, string>()
  for (const { id, name, identity } of old) {
    if (!identity || rows.get(name) !== id)
      continue
    const to = targets.get(identity)
    if (seen.has(identity))
      return []
    seen.add(identity)
    if (to && name !== to && extname(name).toLowerCase() === extname(to).toLowerCase())
      candidates.set(name, to)
  }
  const before = uniqueHashes(old)
  const after = uniqueHashes(files)
  const present = new Map(files.map(file => [file.name, file]))
  const claimed = new Set(candidates.values())
  const unresolved = new Set([
    ...old,
    ...files,
  ].filter(file => !file.hash).map(file => file.size))
  for (const { id, name, hash, size, identity } of old) {
    const current = present.get(name)
    if (!hash || !size || unresolved.has(size) || rows.get(name) !== id || before.get(hash) !== name
      || (current && (!current.hash || current.hash === hash || (identity && current.identity === identity))) || candidates.has(name)) {
      continue
    }
    const to = after.get(hash)
    if (to && !rows.has(to) && !claimed.has(to) && extname(name).toLowerCase() === extname(to).toLowerCase())
      candidates.set(name, to)
  }
  let size
  do {
    size = candidates.size
    for (const [from, to] of candidates) {
      if (rows.has(to) && !candidates.has(to))
        candidates.delete(from)
    }
  } while (size !== candidates.size)
  return Array.from(candidates, ([from, to]) => ({
    from,
    to,
    id: rows.get(from)!,
  }))
}

/**
 * @description 启动、首次访问和监听共用同一提交点。保留缺失登记，避免外部删除级联清理关联。
 */
export function reconcileAttachments(core: Core, item: string, source: 'startup' | 'read' | 'watch' | 'write' = 'read', ready?: Map<string, Stamp>): Move[] {
  try {
    if (isStorageFrozen() || !paperExists(core.handle, item)) {
      if (source === 'write')
        throw new Error('附件存储不可用')
      return []
    }
    if (source !== 'write' && mutationActive(core, item)) {
      retry(core, item)
      return []
    }
    recoverMutation(core, item)
    const key = `attachment-snapshot:${item}`
    const saved = readSnapshot(core, key)
    const rows = new Map(listAttachmentRows(core.handle, item).map(row => [
      String(row.fileName),
      String(row.id),
    ]))
    const initialCount = rows.size
    // 应用内改名提交后，监听通知前还可能发生第二次外部移动。
    const names = new Map(Array.from(rows, ([name, id]) => [id, name]))
    const old = saved.flatMap((entry) => {
      const name = names.get(entry.id)
      return name
        ? [
            { ...entry, name },
          ]
        : []
    })
    const files = scan(core, item)
    prepareHashes(core, item, files, old, ready)
    const moves = matchAttachmentMoves(rows, old, files)
    const targets = new Map(files.map(file => [file.name, file]))
    const pendingSizes = new Set(files.filter(s => !s.hash).map(s => s.size))
    const deferred = new Map(old.filter((s) => {
      const current = targets.get(s.name)
      const replaced = !current || (s.identity && current.identity
        ? s.identity !== current.identity
        : s.version !== current.version)
      return s.hash && replaced && pendingSizes.has(s.size)
    }).map(s => [s.name, s]))
    const missingSizes = new Set(Array.from(deferred.values(), s => s.size))
    const confirmed = new Set(moves.map(move => move.to))
    if (source === 'write' && files.some(file => !rows.has(file.name) && !confirmed.has(file.name) && missingSizes.has(file.size)))
      throw new Error('正在核对可能移动的附件，请稍后重试')
    const paths = moves.map(({ from, to }) => ({
      from: attachmentPath(core, item, from),
      to: attachmentPath(core, item, to),
    }))
    const sources = new Set(paths.map(path => path.from.toLowerCase()))
    for (const { to } of paths) {
      if (!sources.has(to.toLowerCase()) && documentOwner(to))
        throw new Error('移动目标仍在编辑，请先保留草稿并关闭目标文档')
    }
    core.handle.raw.transaction(() => {
      for (const { from, id } of moves) {
        if (!targets.has(from) && lstatSync(attachmentPath(core, item, from), { throwIfNoEntry: false }))
          throw new Error('移动期间原路径已被重新占用')
        renameAttachmentRow(core.handle, id, `.move-${randomUUID()}`)
        rows.delete(from)
      }
      for (const { to, id } of moves) {
        if (inspect(attachmentPath(core, item, to), to).version !== targets.get(to)?.version)
          throw new Error('移动期间文件再次变化')
        renameAttachmentRow(core.handle, id, to)
        rows.set(to, id)
      }
      for (const file of files) {
        if (rows.has(file.name))
          continue
        if (file.size && missingSizes.has(file.size))
          continue
        if (inspect(attachmentPath(core, item, file.name), file.name).version !== file.version)
          throw new Error('登记期间文件再次变化')
        const row = insertAttachment(core.handle, item, extname(file.name).slice(1).toLowerCase(), file.name)
        rows.set(file.name, String(row.id))
      }
    })()
    const next = files.filter(file => rows.has(file.name)).map((file) => {
      const prior = deferred.get(file.name)
      const snapshot = prior && prior.id === rows.get(file.name)
        ? prior
        : file
      return {
        ...snapshot,
        id: rows.get(file.name)!,
      }
    })
    for (const s of old) {
      if (!targets.has(s.name) && rows.get(s.name) === s.id)
        next.push(s)
    }
    saveSnapshot(core, key, next, saved)
    if (ready && !moves.length && rows.size > initialCount)
      listeners.get(core)?.('attachments-changed', { paperId: item })
    if (moves.length && source !== 'startup') {
      remapDocuments(paths)
      if (source !== 'watch')
        listeners.get(core)?.('attachments-changed', { paperId: item, moves })
    }
    const unresolved = files.some(file => file.size && !file.hash)
    if (ready && unresolved) {
      retry(core, item)
    }
    else if (!unresolved) {
      clearTimeout(retries.get(core)?.get(item)?.timer)
      retries.get(core)?.delete(item)
    }
    return moves
  }
  catch (error) {
    retry(core, item)
    logger.warn(`附件核对未完成，保留原登记：${item}`, error)
    if (source === 'write')
      throw error
  }
  return []
}

/**
 * @description 用户操作发出后路径可能已被外部移动并重新占用，拒绝将旧操作套用到新文件。
 */
export function checkAttachmentOperation(core: Core, item: string, name: string): void {
  const matches = (path: string): boolean => path === name || path.startsWith(`${name}/`)
  if (reconcileAttachments(core, item, 'write').some(move => matches(move.from) || matches(move.to)))
    throw new Error(`附件路径已变化，请刷新后重试：${name}`)
  checkDraft(attachmentPath(core, item, name), true)
}
