import { createHash, randomUUID } from 'node:crypto'
import { closeSync, fstatSync, ftruncateSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { basename, extname, isAbsolute, relative, sep } from 'node:path'
import { type Core } from '@main/infra/core'
import { newId } from '@main/infra/db/client'
import { writeDurably } from '@main/infra/db/durability'
import { checkDraft, commitDocument, documentOwner, remapDocuments } from '@main/infra/documentFiles'
import { checkedFilePath, matchesFilePrefix, publishExclusive } from '@main/infra/files/operations'
import { fileFingerprint, fileVersion, physicalIdentity } from '@main/infra/files/version'
import { attachmentPath, attachmentsRoot, resolveFolder } from '@main/infra/paths'
import { isRecord } from '@main/infra/records'
import { shell } from 'electron'
import log from 'electron-log/main'
import { queueRemovedAttachments } from './cleanup'
import { isImageReferenceDocument, rebaseDocumentImageReferences } from './markdownImageRefs'
import { deleteAttachmentRow, getAttachmentByItem, insertAttachment, listAttachmentRows, renameAttachmentRow, switchMainAttachment } from './repos'
import { rememberPublished } from './snapshot'

const logger = log.scope('attachment-mutations')
const active = new WeakMap<Core, Set<string>>()
interface Entry { id: string, name: string, original?: string }
interface Mutation {
  from: string
  to: string
  stamp: string
  entries: Entry[]
  kind: 'move' | 'delete' | 'disposed' | 'create' | 'replace' | 'publish' | 'update' | 'remove'
  replacement?: string
  replacementId?: string
  backupVersion?: string
  copyIdentity?: string
  copySource?: string
  committed?: boolean
}

/**
 * @description 异步回收期间阻止同一条目重入，其他条目仍可独立提交。
 */
export function mutationActive(core: Core, item: string): boolean {
  return active.get(core)?.has(item) ?? false
}

/**
 * @description 逐级拒绝外部替换的目录链接，恢复记录也使用同一检查。
 */
export function checkedPath(core: Core, item: string, name: string): string {
  const path = attachmentPath(core, item, name)
  checkedFilePath(attachmentsRoot(core.dataDir), [
    basename(resolveFolder(core, item)),
    ...name.split('/'),
  ])
  return path
}

/**
 * @description 创建附件所需的父目录，逐段拒绝目录链接。
 * @returns 已校验的附件路径。
 */
export function ensureAttachmentParent(core: Core, item: string, name: string): string {
  const path = attachmentPath(core, item, name)
  const root = attachmentsRoot(core.dataDir)
  mkdirSync(root, { recursive: true })
  checkedFilePath(root, [
    basename(resolveFolder(core, item)),
    ...name.split('/'),
  ], true)
  return path
}

/**
 * @description 改名可能改变状态时间，使用物理身份确认回滚对象。
 */
function stamp(path: string): string {
  const stat = lstatSync(path, { bigint: true, throwIfNoEntry: false })
  if (!stat)
    return ''
  if (!stat.isDirectory() && !stat.isFile())
    throw new Error('附件类型已变化')
  return [
    physicalIdentity(stat),
    stat.isDirectory()
      ? 'd'
      : 'f',
  ].join(':')
}

/**
 * @description 恢复时还要排除同一文件已被外部写入的情况。
 */
function replacementVersion(path: string): string {
  const stat = lstatSync(path, { bigint: true, throwIfNoEntry: false })
  return stat?.isFile()
    ? [
        physicalIdentity(stat),
        stat.size,
        stat.mtimeNs,
      ].join(':')
    : ''
}

/**
 * @description 无法硬链接时先记录副本身份，保留可核对的暂存来源。
 */
function publishMutationFile(core: Core, item: string, op: Mutation, draft: string, path: string): string {
  return publishExclusive(draft, path, (identity) => {
    const source = relative(resolveFolder(core, item), draft).split(sep).join('/')
    if (!source || source.startsWith('..') || isAbsolute(source) || replacementVersion(draft) !== op.replacement)
      return
    checkedPath(core, item, source)
    op.copyIdentity = identity
    op.copySource = source
    record(core, item, op)
  })
}

/**
 * @description 仅删除身份匹配且内容仍为暂存前缀的未完成副本。
 */
function discardIncompleteCopy(core: Core, item: string, op: Mutation, target: string): void {
  if (!op.copyIdentity || !op.copySource)
    return
  const stat = lstatSync(target, { bigint: true, throwIfNoEntry: false })
  if (!stat?.isFile() || physicalIdentity(stat) !== op.copyIdentity)
    return
  const source = checkedPath(core, item, op.copySource)
  const fingerprint = fileFingerprint(target)
  if (replacementVersion(source) === op.replacement && matchesFilePrefix(source, target) && fileFingerprint(target) === fingerprint) {
    checkDraft(target)
    unlinkSync(target)
  }
}

/**
 * @description 固定本次操作的附件集合，禁止异步返回后按目录前缀重新选取。
 */
function capture(core: Core, item: string, name: string, directory: boolean): Entry[] {
  return listAttachmentRows(core.handle, item)
    .filter(row => directory
      ? String(row.fileName).startsWith(`${name}/`)
      : row.fileName === name)
    .map(row => ({
      id: String(row.id),
      name: String(row.fileName),
    }))
}

/**
 * @description 在设备库记录尚未完成的磁盘切换，不向远端发布。
 */
function record(core: Core, item: string, op?: Mutation): void {
  const key = `attachment-mutation:${item}`
  const db = core.localHandle.raw
  writeDurably(core.localHandle, () => {
    if (!op)
      db.prepare('DELETE FROM settings WHERE key = ?').run(key)
    else
      db.prepare('INSERT INTO settings(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(key, JSON.stringify(op))
  })
}

/**
 * @description 仅删除仍属于本次操作的原登记。重复恢复不会触碰原路径上的新身份。
 */
function finishDelete(core: Core, item: string, op: Mutation): void {
  core.handle.raw.transaction(() => {
    let main = false
    for (const entry of op.entries) {
      const row = getAttachmentByItem(core.handle, item, entry.name)
      if (row?.id !== entry.id)
        continue
      main ||= row.isMain
      deleteAttachmentRow(core.handle, entry.id)
    }
    if (main) {
      const next = listAttachmentRows(core.handle, item).find(row => row.ext === 'pdf'
        && lstatSync(attachmentPath(core, item, String(row.fileName)), { throwIfNoEntry: false })?.isFile())
      if (next)
        switchMainAttachment(core.handle, item, String(next.id))
    }
  })()
}

/**
 * @description 只对内容仍与移动前一致的文档重算相对引用，崩溃后重复执行不会二次改写。
 */
function finishMove(core: Core, item: string, op: Mutation): void {
  const paths = op.entries.map((entry) => {
    const name = op.to + entry.name.slice(op.from.length)
    return {
      from: attachmentPath(core, item, entry.name),
      to: attachmentPath(core, item, name),
      entry,
      name,
    }
  })
  remapDocuments(paths)
  for (const { entry, name } of paths) {
    if (!entry.original || getAttachmentByItem(core.handle, item, name)?.id !== entry.id)
      continue
    const target = checkedPath(core, item, name)
    if (!lstatSync(target, { throwIfNoEntry: false })?.isFile())
      continue
    checkDraft(target)
    const text = readFileSync(target, 'utf8')
    if (createHash('sha256').update(text).digest('hex') !== entry.original)
      continue
    if (commitDocument(target, rebaseDocumentImageReferences(text, entry.name, name), text) !== null)
      throw new Error('更新图片引用时文档已变化')
  }
}

/**
 * @description 核对本机恢复记录。未提交的改名只在原路径空闲且目标身份一致时回滚。
 */
export function recoverMutation(core: Core, item: string): void {
  if (mutationActive(core, item))
    throw new Error('附件正在处理中，请稍后重试')
  const db = core.localHandle.raw
  const key = `attachment-mutation:${item}`
  const row = db.prepare('SELECT value FROM settings WHERE key=?').get(key) as { value: string } | undefined
  if (!row)
    return
  let op: Mutation
  try {
    const data: unknown = JSON.parse(row.value)
    if (!isRecord(data) || typeof data.from !== 'string' || typeof data.to !== 'string'
      || typeof data.stamp !== 'string' || ![
      'move',
      'delete',
      'disposed',
      'create',
      'replace',
      'publish',
      'update',
      'remove',
    ].includes(String(data.kind))
    || ((data.kind === 'replace' || data.kind === 'publish' || data.kind === 'update') && typeof data.replacement !== 'string')
    || (data.replacementId !== undefined && typeof data.replacementId !== 'string')
    || (data.backupVersion !== undefined && typeof data.backupVersion !== 'string')
    || (data.copyIdentity !== undefined && typeof data.copyIdentity !== 'string')
    || (data.copySource !== undefined && typeof data.copySource !== 'string')
    || (data.committed !== undefined && typeof data.committed !== 'boolean')
    || (data.kind === 'create' && !/^[a-f0-9-]{36}$/.test(data.to))
    || (data.kind !== 'move' && data.kind !== 'create' && !/^\.paperbrain-delete-[a-f0-9-]{36}$/.test(data.to))
    || !Array.isArray(data.entries) || !data.entries.every((e: unknown) => isRecord(e) && typeof e.id === 'string'
      && typeof e.name === 'string' && (e.name === data.from || e.name.startsWith(`${String(data.from)}/`)))) {
      throw new Error('附件恢复记录无效')
    }
    op = data as unknown as Mutation
    attachmentPath(core, item, op.from)
    attachmentPath(core, item, op.to)
  }
  catch (error) {
    logger.warn('隔离损坏的附件操作记录', error)
    db.prepare('UPDATE settings SET key=? WHERE key=?').run(`invalid:${key}:${randomUUID()}`, key)
    return
  }
  if (op.kind === 'publish') {
    const target = checkedPath(core, item, op.from)
    const entry = op.entries[0]
    if (!entry || entry.name !== op.from)
      throw new Error('附件发布恢复记录不完整')
    const row = getAttachmentByItem(core.handle, item, op.from)
    if (row?.id !== entry.id && lstatSync(target, { throwIfNoEntry: false })) {
      if (!row && replacementVersion(target) !== op.replacement)
        discardIncompleteCopy(core, item, op, target)
      if (!lstatSync(target, { throwIfNoEntry: false })) {
        record(core, item)
        return
      }
      if (row || replacementVersion(target) !== op.replacement)
        throw new Error(`附件发布状态无法确认，请保留并检查文件：${op.from}`)
      unlinkSync(target)
    }
  }
  else if (op.kind === 'replace' || op.kind === 'update') {
    const target = checkedPath(core, item, op.from)
    const backup = checkedPath(core, item, op.to)
    const entry = op.entries[0]
    if (!entry || entry.name !== op.from)
      throw new Error('下载恢复记录不完整')
    const row = getAttachmentByItem(core.handle, item, op.from)
    const previous = row?.id === entry.id
    const committed = op.kind === 'update'
      ? op.committed === true
      : !previous
    if ((op.kind === 'update' && !previous) || (op.kind === 'replace' && !previous && op.replacementId && row?.id !== op.replacementId))
      throw new Error('PDF 替换登记无法确认，请保留恢复文件')
    const saved = stamp(backup)
    if (saved && (saved !== op.stamp || (op.backupVersion && replacementVersion(backup) !== op.backupVersion)))
      throw new Error('附件备份已变化，请保留恢复文件')
    if (op.stamp && !saved) {
      const current = replacementVersion(target)
      const missingBackup = committed
        ? current !== op.replacement
        : stamp(target) !== op.stamp
      if (missingBackup)
        throw new Error('附件备份缺失，请保留恢复记录')
    }
    if (!committed && replacementVersion(target) !== op.replacement)
      discardIncompleteCopy(core, item, op, target)
    if (!committed && replacementVersion(target) === op.replacement) {
      checkDraft(target)
      unlinkSync(target)
    }
    if (op.stamp && saved === op.stamp) {
      if (committed) {
        if (!op.backupVersion || replacementVersion(target) !== op.replacement)
          throw new Error('PDF 替换结果无法确认，请保留恢复文件')
        unlinkSync(backup)
      }
      else if (!stamp(target)) {
        publishExclusive(backup, target)
        if (replacementVersion(backup) === op.backupVersion)
          unlinkSync(backup)
        else
          throw new Error('PDF 备份已变化，请保留恢复文件')
      }
      else if (replacementVersion(target) === replacementVersion(backup)) {
        unlinkSync(backup)
      }
      else {
        throw new Error('PDF 恢复路径已被占用，请保留两侧文件')
      }
    }
  }
  else if (op.kind === 'remove') {
    const target = checkedPath(core, item, op.from)
    const backup = checkedPath(core, item, op.to)
    const entry = op.entries[0]
    if (!entry || getAttachmentByItem(core.handle, item, op.from)?.id !== entry.id)
      throw new Error('附件删除归属无法确认，请保留恢复文件')
    const saved = stamp(backup)
    if (saved && (saved !== op.stamp || replacementVersion(backup) !== op.backupVersion))
      throw new Error('附件删除备份已变化，请保留恢复文件')
    if (saved) {
      if (!op.committed && !stamp(target)) {
        publishExclusive(backup, target)
      }
      else if (!op.committed && replacementVersion(target) !== op.backupVersion) {
        throw new Error('附件恢复路径已被占用，请保留两侧文件')
      }
      if (replacementVersion(backup) !== op.backupVersion)
        throw new Error('附件删除备份已变化，请保留恢复文件')
      unlinkSync(backup)
    }
    else if (!op.committed && replacementVersion(target) !== op.backupVersion) {
      throw new Error('附件删除备份缺失，请保留恢复记录')
    }
  }
  else if (op.kind === 'create') {
    const entry = op.entries[0]
    const target = attachmentPath(core, item, op.from)
    const current = lstatSync(target, { throwIfNoEntry: false })
    if (current)
      checkedPath(core, item, op.from)
    if (entry && entry.name === op.from && getAttachmentByItem(core.handle, item, entry.name)?.id === entry.id && current?.isFile()) {
      const marker = current.size === op.to.length && readFileSync(target, 'utf8') === op.to
      if (marker || (!current.size && op.stamp && stamp(target) === op.stamp))
        unlinkSync(target)
    }
  }
  else if (op.kind === 'disposed') {
    finishDelete(core, item, op)
  }
  else if (op.kind === 'move' && op.entries.every(e => getAttachmentByItem(core.handle, item, op.to + e.name.slice(op.from.length))?.id === e.id)) {
    finishMove(core, item, op)
  }
  else {
    const target = attachmentPath(core, item, op.to)
    if (op.stamp && stamp(target) === op.stamp && checkedPath(core, item, op.to) === target) {
      const original = checkedPath(core, item, op.from)
      if (!stamp(original)) {
        renameSync(target, original)
      }
      else if (op.kind === 'delete') {
        const recovered = checkedPath(core, item, `恢复-${randomUUID()}-${op.from.split('/').at(-1)}`)
        renameSync(target, recovered)
        logger.warn('原路径已被占用，已单独保留删除暂存内容', recovered)
      }
    }
  }
  if (op.kind === 'disposed' || op.kind === 'create' || op.kind === 'replace')
    queueRemovedAttachments(core, item, op.entries.map(entry => entry.id))
  record(core, item)
}

/**
 * @description 文件和文件夹共用一次磁盘改名及主库事务，图片引用在提交后按原内容复核。
 */
export function moveEntryOnDisk(core: Core, item: string, from: string, to: string, directory: boolean) {
  try {
    recoverMutation(core, item)
    const source = checkedPath(core, item, from)
    const target = checkedPath(core, item, to)
    checkDraft(source, true)
    checkDraft(target, true)
    const entries = capture(core, item, from, directory)
    const op: Mutation = {
      kind: 'move',
      from,
      to,
      stamp: stamp(source),
      entries,
    }
    if (!op.stamp || stamp(target) || lstatSync(source).isDirectory() !== directory || (!directory && !entries.length))
      throw new Error('移动源或目标已变化')
    for (const entry of entries) {
      const name = to + entry.name.slice(from.length)
      if (documentOwner(attachmentPath(core, item, name)) || getAttachmentByItem(core.handle, item, name))
        throw new Error('目标位置已有附件登记')
      if (isImageReferenceDocument(entry.name) && name.split('/').length !== entry.name.split('/').length) {
        const path = attachmentPath(core, item, entry.name)
        if (lstatSync(path, { throwIfNoEntry: false })?.isFile())
          entry.original = createHash('sha256').update(readFileSync(checkedPath(core, item, entry.name))).digest('hex')
      }
    }
    record(core, item, op)
    try {
      if (stamp(source) !== op.stamp || stamp(target))
        throw new Error('移动前附件已变化')
      renameSync(source, target)
      writeDurably(core.handle, () => core.handle.raw.transaction(() => {
        if (stamp(target) !== op.stamp)
          throw new Error('移动期间目标已变化')
        for (const entry of entries)
          renameAttachmentRow(core.handle, entry.id, to + entry.name.slice(from.length))
      })())
    }
    finally {
      recoverMutation(core, item)
    }
    return { ok: true, name: to }
  }
  catch (error) {
    return {
      error: String(error),
    }
  }
}

/**
 * @description 将待删除对象原子移出可见路径，再等待系统回收。未确认成功时保留登记。
 */
export async function deleteEntryOnDisk(core: Core, item: string, from: string, directory: boolean, permanent: boolean) {
  const busy = active.get(core) ?? new Set<string>()
  active.set(core, busy)
  try {
    recoverMutation(core, item)
    const source = attachmentPath(core, item, from)
    checkDraft(source, true)
    const entries = capture(core, item, from, directory)
    const op: Mutation = {
      kind: 'delete',
      from,
      to: `.paperbrain-delete-${randomUUID()}`,
      stamp: stamp(source),
      entries,
    }
    if (!directory && !entries.length)
      throw new Error('附件不存在')
    if (op.stamp && lstatSync(checkedPath(core, item, from)).isDirectory() !== directory)
      throw new Error('附件类型已变化')
    const stage = attachmentPath(core, item, op.to)
    record(core, item, op)
    busy.add(item)
    try {
      if (op.stamp) {
        if (stamp(source) !== op.stamp || stamp(stage))
          throw new Error('删除前附件已变化')
        renameSync(source, stage)
        if (stamp(stage) !== op.stamp)
          throw new Error('删除期间附件已变化')
        if (permanent)
          await rm(stage, { recursive: directory })
        else
          await shell.trashItem(stage)
      }
      op.kind = 'disposed'
      record(core, item, op)
    }
    finally {
      busy.delete(item)
      recoverMutation(core, item)
    }
    return { ok: true }
  }
  catch (error) {
    logger.warn('附件删除未完成', error)
    return {
      error: String(error),
    }
  }
}

/**
 * @description 通过排他句柄建立占位，预先记录随机标记。登记事务完成前清空同一句柄，不依赖硬链接。
 */
export function replaceMissingAttachment(core: Core, item: string, name: string, old: { id: string, isMain: boolean }): void {
  recoverMutation(core, item)
  const path = checkedPath(core, item, name)
  checkDraft(path)
  const op: Mutation = {
    kind: 'create',
    from: name,
    to: randomUUID(),
    stamp: '',
    entries: [
      { id: old.id, name },
    ],
  }
  record(core, item, op)
  try {
    const fd = openSync(path, 'wx+')
    try {
      writeFileSync(fd, op.to)
      const file = fstatSync(fd, { bigint: true })
      op.stamp = `${physicalIdentity(file)}:f`
      record(core, item, op)
      writeDurably(core.handle, () => core.handle.raw.transaction(() => {
        if (getAttachmentByItem(core.handle, item, name)?.id !== old.id || stamp(path) !== op.stamp
          || lstatSync(path).size !== op.to.length || readFileSync(path, 'utf8') !== op.to) {
          throw new Error('新建期间附件已变化')
        }
        deleteAttachmentRow(core.handle, old.id)
        insertAttachment(core.handle, item, extname(name).slice(1).toLowerCase(), name, { isMain: old.isMain })
        if (stamp(path) !== op.stamp || fstatSync(fd).size !== op.to.length || readFileSync(path, 'utf8') !== op.to)
          throw new Error('新建期间占位文件已变化')
        ftruncateSync(fd, 0)
        if (stamp(path) !== op.stamp || lstatSync(path).size)
          throw new Error('新建期间文件已替换')
      })())
    }
    finally {
      closeSync(fd)
    }
  }
  finally {
    recoverMutation(core, item)
  }
}

/**
 * @description 先记录新附件身份，再排他发布并提交登记，异常退出后按身份恢复。
 */
export function publishNewAttachment(core: Core, item: string, name: string, draft: string, isMain?: boolean, editorId?: number): void {
  recoverMutation(core, item)
  const path = checkedPath(core, item, name)
  if (!editorId || documentOwner(path)?.id !== editorId)
    checkDraft(path)
  if (getAttachmentByItem(core.handle, item, name))
    throw new Error('同名附件已登记')
  const version = replacementVersion(draft)
  if (!version)
    throw new Error('附件暂存文件不可用')
  const id = newId()
  const op: Mutation = {
    kind: 'publish',
    from: name,
    to: `.paperbrain-delete-${randomUUID()}`,
    stamp: '',
    replacement: version,
    entries: [
      { id, name },
    ],
  }
  record(core, item, op)
  try {
    let installed: string
    try {
      installed = publishMutationFile(core, item, op, draft, path)
    }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST')
        record(core, item)
      throw error
    }
    op.replacement = replacementVersion(path)
    if (!op.replacement || fileVersion(path) !== installed)
      throw new Error('发布期间附件已变化')
    record(core, item, op)
    writeDurably(core.handle, () => core.handle.raw.transaction(() => {
      if (getAttachmentByItem(core.handle, item, name) || fileVersion(path) !== installed)
        throw new Error('登记期间附件已变化')
      insertAttachment(core.handle, item, extname(name).slice(1).toLowerCase(), name, { id, isMain })
      if (fileVersion(path) !== installed)
        throw new Error('登记期间附件已变化')
    })())
    rememberPublished(core, item, id, path, name, draft)
  }
  finally {
    recoverMutation(core, item)
  }
}

/**
 * @description 保留附件身份更新内容，先隔离原文件，再排他安装暂存结果。
 */
export function updateAttachmentContent(core: Core, item: string, name: string, id: string, version: string | null, draft: string, editorId?: number): void {
  recoverMutation(core, item)
  const path = checkedPath(core, item, name)
  if (!editorId || documentOwner(path)?.id !== editorId)
    checkDraft(path)
  const current = lstatSync(path, { throwIfNoEntry: false })
  if (getAttachmentByItem(core.handle, item, name)?.id !== id
    || (current
      ? !current.isFile() || fileVersion(path) !== version
      : version !== null)) {
    throw new Error('附件在准备期间已变化')
  }
  const op: Mutation = {
    kind: 'update',
    from: name,
    to: `.paperbrain-delete-${randomUUID()}`,
    stamp: stamp(path),
    replacement: replacementVersion(draft),
    backupVersion: replacementVersion(path),
    entries: [
      { id, name },
    ],
  }
  if (!op.replacement)
    throw new Error('附件暂存文件不可用')
  record(core, item, op)
  try {
    installReplacement(core, item, op, draft)
    if (getAttachmentByItem(core.handle, item, name)?.id !== id)
      throw new Error('附件归属已变化')
    op.committed = true
    record(core, item, op)
    rememberPublished(core, item, id, path, name, draft)
  }
  finally {
    recoverMutation(core, item)
  }
}

/**
 * @description 同步裁决移除内容时保留附件登记，使用备份保护磁盘切换。
 */
export function removeAttachmentContentOnDisk(core: Core, item: string, name: string, id: string, version: string): void {
  recoverMutation(core, item)
  const path = checkedPath(core, item, name)
  checkDraft(path)
  if (getAttachmentByItem(core.handle, item, name)?.id !== id || fileVersion(path) !== version)
    throw new Error('附件在删除前已变化')
  const op: Mutation = {
    kind: 'remove',
    from: name,
    to: `.paperbrain-delete-${randomUUID()}`,
    stamp: stamp(path),
    backupVersion: replacementVersion(path),
    entries: [
      { id, name },
    ],
  }
  record(core, item, op)
  try {
    const backup = checkedPath(core, item, op.to)
    if (stamp(backup) || fileVersion(path) !== version)
      throw new Error('附件删除前已变化')
    renameSync(path, backup)
    if (replacementVersion(backup) !== op.backupVersion || stamp(path)
      || getAttachmentByItem(core.handle, item, name)?.id !== id) {
      throw new Error('附件删除期间已变化')
    }
    op.committed = true
    record(core, item, op)
  }
  finally {
    recoverMutation(core, item)
  }
}

/**
 * @description 以恢复记录保护原文件，目标被外部占用时拒绝覆盖。
 */
function installReplacement(core: Core, item: string, op: Mutation, draft: string): void {
  const path = checkedPath(core, item, op.from)
  const backup = checkedPath(core, item, op.to)
  if (op.stamp && replacementVersion(path) === op.backupVersion)
    renameSync(path, backup)
  else if (op.stamp)
    throw new Error('附件在安装前已变化')
  if (stamp(path) || stamp(backup) !== op.stamp || (op.stamp && replacementVersion(backup) !== op.backupVersion))
    throw new Error('附件在安装期间已变化')
  const installed = publishMutationFile(core, item, op, draft, path)
  op.replacement = replacementVersion(path)
  if (!op.replacement || fileVersion(path) !== installed)
    throw new Error('附件安装期间已变化')
  record(core, item, op)
}

/**
 * @description 下载覆盖使用原登记快照和可回滚备份，保留原有明确替换时切换身份的规则。
 */
export function replaceDownloadedPdf(core: Core, item: string, name: string, previous: { id: string, isMain: boolean }, draft: string): void {
  recoverMutation(core, item)
  const path = checkedPath(core, item, name)
  const op: Mutation = {
    kind: 'replace',
    from: name,
    to: `.paperbrain-delete-${randomUUID()}`,
    entries: [
      { id: previous.id, name },
    ],
    stamp: stamp(path),
    replacement: replacementVersion(draft),
    replacementId: newId(),
    backupVersion: replacementVersion(path),
  }
  if (!op.replacement || !lstatSync(draft).isFile())
    throw new Error('下载文件不可用')
  record(core, item, op)
  try {
    checkDraft(path)
    installReplacement(core, item, op, draft)
    const row = writeDurably(core.handle, () => core.handle.raw.transaction(() => {
      if (getAttachmentByItem(core.handle, item, name)?.id !== previous.id || replacementVersion(path) !== op.replacement)
        throw new Error('PDF 登记已变化')
      deleteAttachmentRow(core.handle, previous.id)
      return insertAttachment(core.handle, item, 'pdf', name, { id: op.replacementId, isMain: previous.isMain })
    })())
    rememberPublished(core, item, String(row.id), path, name, draft)
  }
  finally {
    recoverMutation(core, item)
  }
}
