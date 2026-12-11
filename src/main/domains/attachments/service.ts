/**
 * @description 附件文件与表行同步：入库复制、清单扫描、改名/移动/删除、文本附件读写、启动修复，
 * 以及跨域副作用编排。
 * 不变量：DB 事务是唯一提交点，磁盘动作围绕提交点先暂存、后生效——任何失败只落在
 * 孤儿文件方向（文件多于行），残留由启动修复收敛；禁止产生「行在文件无」的死行。
 */

import { randomUUID } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { mkdtemp } from 'node:fs/promises'
import { basename, extname, isAbsolute, join, relative, sep } from 'node:path'
import { Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { allAttachments, attachmentsByFileName, deleteAttachmentFolderRows, deleteAttachmentRow, firstPdfAttachment, getAttachment, getAttachmentByItem, getMainAttachment, insertAttachment, listAttachmentRows, paperExists, renameAttachmentFolderRows, renameAttachmentRow, switchMainAttachment } from '@main/domains/attachments/repos'
import { type AttachmentDeps } from '@main/domains/attachments/types'
import { type Core, type Emitter, isUnsafePathPart } from '@main/infra/core'
import { type Json } from '@main/infra/db/client'
import { isStorageFrozen } from '@main/infra/freeze'
import { attachmentPath, attachmentsRoot, resolveFolder } from '@main/infra/paths'
import { isTextAttachment, JSON_CANVAS_EXT } from '@shared/lib/attachmentKinds'
import { hasReservedFileChar, sanitizeId } from '@shared/lib/sanitize'
import { type AttachmentRevealTarget, type AttachmentSource } from '@shared/types'
import { shell } from 'electron'
import log from 'electron-log/main'
import { type Dirent, existsSync, lstatSync, mkdirSync, readdirSync, readFile, readFileSync, realpathSync, remove, renameSync, rmSync, statSync, writeFileSync } from 'fs-extra'

export type { AttachmentDeps } from '@main/domains/attachments/types'

const attLog = log.scope('attachments')

/**
 * @description 附件行补文件字节数（stat 失败时省略 size 字段）。
 */
function entryWithSize(core: Core, id: string, e: Json): Json {
  let size: number | undefined
  try {
    size = statSync(attachmentPath(core, id, String(e.fileName))).size
  }
  catch {
    size = undefined
  }
  return size === undefined
    ? e
    : { ...e, size }
}

/**
 * @description 该论文附件列表：附件根目录、可见子目录与带字节数的登记行。
 */
export function listAttachments(core: Core, id: string): Json {
  const folder = resolveFolder(core, id)
  discoverUnregisteredAttachments(core, id, folder)
  const files = (listAttachmentRows(core.handle, id)).map(e => entryWithSize(core, id, e))
  return {
    folder,
    files,
    directories: scanAttachmentDirectories(folder),
  }
}

/**
 * @description 解析已登记附件的安全磁盘路径，供系统级文件拖动使用。
 * @param core 存储上下文。
 * @param id 论文 id。
 * @param fileName 附件根目录内的相对路径。
 * @returns 已登记普通文件的真实路径。
 * @remarks 拒绝缺失附件、符号链接及附件根目录外的路径。
 */
export function attachmentPathForDrag(core: Core, id: string, fileName: string): string {
  if (!getAttachmentByItem(core.handle, id, fileName))
    throw new Error('附件不存在或尚未登记')

  const path = attachmentPath(core, id, fileName)
  let current = resolveFolder(core, id)
  const itemStat = lstatSync(current)
  if (!itemStat.isDirectory() || itemStat.isSymbolicLink())
    throw new Error('附件目录不可拖动')

  const parts = fileName.split('/')
  for (const part of parts.slice(0, -1)) {
    current = join(current, part)
    const directoryStat = lstatSync(current)
    if (!directoryStat.isDirectory() || directoryStat.isSymbolicLink())
      throw new Error('附件目录不可拖动')
  }

  const fileStat = lstatSync(path)
  if (!fileStat.isFile() || fileStat.isSymbolicLink())
    throw new Error('附件文件不可拖动')

  const root = realpathSync(attachmentsRoot(core.dataDir))
  const resolvedPath = realpathSync(path)
  const rootRelativePath = relative(root, resolvedPath)
  if (rootRelativePath === '..' || rootRelativePath.startsWith(`..${sep}`) || isAbsolute(rootRelativePath))
    throw new Error('附件路径越界')
  return resolvedPath
}

/**
 * @description 从系统文件拖放路径还原 PaperBrain 附件来源。
 * @param core 存储上下文。
 * @param filePath 系统拖放提供的绝对文件路径。
 * @returns 已登记附件来源；路径不属于文库附件时返回 null。
 */
export function resolveAttachmentDrag(
  core: Core,
  filePath: string,
): { paperId: string, fileName: string } | null {
  const rootPath = attachmentsRoot(core.dataDir)
  if (!filePath || !isAbsolute(filePath) || !existsSync(rootPath) || !existsSync(filePath))
    return null

  const fileStat = lstatSync(filePath)
  if (!fileStat.isFile() || fileStat.isSymbolicLink())
    return null

  const root = realpathSync(rootPath)
  const resolvedPath = realpathSync(filePath)
  const relativePath = relative(root, resolvedPath)
  if (relativePath === '..' || relativePath.startsWith(`..${sep}`) || isAbsolute(relativePath))
    return null

  const [itemDirectory, ...fileParts] = relativePath.split(sep)
  if (!itemDirectory || fileParts.length === 0)
    return null
  const fileName = fileParts.join('/')
  const matches = attachmentsByFileName(core.handle, fileName)
    .filter(entry => sanitizeId(entry.item_id, 'item') === itemDirectory)
  if (matches.length !== 1)
    return null

  attachmentPathForDrag(core, matches[0].item_id, fileName)
  return { paperId: matches[0].item_id, fileName }
}

/**
 * @description 收集附件根目录下的可见子目录路径。
 * @param folder 当前扫描目录。
 * @param prefix 相对附件根目录的路径前缀。
 * @returns 以正斜杠分隔的子目录相对路径；隐藏目录与符号链接会跳过。
 */
function scanAttachmentDirectories(folder: string, prefix = ''): string[] {
  if (!existsSync(folder))
    return []
  let entries: Dirent[]
  try {
    entries = readdirSync(folder, { withFileTypes: true })
  }
  catch (e) {
    attLog.warn(`附件目录扫描失败: ${folder}: ${String((e as Error)?.message ?? e)}`)
    return []
  }
  const directories: string[] = []
  for (const entry of entries) {
    if (entry.name.startsWith('.') || !entry.isDirectory())
      continue
    const directory = prefix
      ? `${prefix}/${entry.name}`
      : entry.name
    directories.push(directory, ...scanAttachmentDirectories(join(folder, entry.name), directory))
  }
  return directories
}

/**
 * @description 收集可见附件文件并转换为以正斜杠分隔的相对路径。
 * @param folder 当前扫描目录。
 * @param prefix 相对附件根目录的路径前缀。
 * @returns 普通文件路径与修改时间；隐藏目录与符号链接会跳过。
 */
function scanAttachmentFiles(
  folder: string,
  prefix = '',
): Array<{ fileName: string, mtime: number }> {
  if (!existsSync(folder))
    return []
  let entries: Dirent[]
  try {
    entries = readdirSync(folder, { withFileTypes: true })
  }
  catch (e) {
    attLog.warn(`附件目录扫描失败: ${folder}: ${String((e as Error)?.message ?? e)}`)
    return []
  }
  const files: Array<{ fileName: string, mtime: number }> = []
  for (const entry of entries) {
    if (entry.name.startsWith('.'))
      continue
    const fileName = prefix
      ? `${prefix}/${entry.name}`
      : entry.name
    const path = join(folder, entry.name)
    if (entry.isDirectory()) {
      files.push(...scanAttachmentFiles(path, fileName))
      continue
    }
    if (!entry.isFile())
      continue
    let mtime = 0
    try {
      mtime = statSync(path).mtimeMs
    }
    catch (e) {
      attLog.debug(`附件文件状态读取失败: ${path}: ${String((e as Error)?.message ?? e)}`)
    }
    files.push({ fileName, mtime })
  }
  return files
}

/**
 * @description 扫描附件目录并登记其中尚未入库的可见文件。
 * @param core 存储上下文。
 * @param id 论文 id。
 * @param folder 论文附件目录。
 * @remarks 所有扩展名的普通文件都会登记；隐藏目录与符号链接不纳入扫描。
 */
function discoverUnregisteredAttachments(core: Core, id: string, folder: string): void {
  const known = new Set(
    (listAttachmentRows(core.handle, id) as Array<{ fileName: string }>).map(row => row.fileName),
  )
  const scannedFiles = scanAttachmentFiles(folder)
    .sort((a, b) => a.mtime - b.mtime || a.fileName.localeCompare(b.fileName))
  for (const file of scannedFiles) {
    if (known.has(file.fileName))
      continue
    try {
      attachmentPath(core, id, file.fileName)
    }
    catch (e) {
      attLog.warn(`附件列表：文件路径无效，跳过: item=${id} file=${file.fileName}: ${String((e as Error)?.message ?? e)}`)
      continue
    }
    const ext = extname(file.fileName).slice(1).toLowerCase()
    try {
      insertAttachment(core.handle, id, ext, file.fileName)
      known.add(file.fileName)
      attLog.info(`附件列表：采纳扫描文件为附件: item=${id} file=${file.fileName}`)
    }
    catch (e) {
      attLog.warn(`附件列表：子目录文件登记失败: item=${id} file=${file.fileName}: ${String((e as Error)?.message ?? e)}`)
    }
  }
}

/**
 * @description 用系统默认程序打开附件相对路径。
 * @remarks 相对路径与存在性各做一道边界校验；shell.openPath 失败串转为抛错。
 */
export async function openAttachment(core: Core, id: string, name: string): Promise<void> {
  const path = attachmentPath(core, id, name)
  if (!existsSync(path))
    throw new Error(`文件不存在：${name}`)
  const err = await shell.openPath(path)
  if (err)
    throw new Error(err)
}

/* ---------- 拖拽/选择入库（流式复制 + 复制进度事件） ---------- */

/** 附件复制链串行化：itemId → 在途链尾（并发 attach_file 排队，目标名去重与落行互斥）。 */
const attachChains = new Map<string, Promise<void>>()

/**
 * @description 单次附件导入批次的取消控制与失败摘要。
 */
interface AttachmentCopyBatch {
  cancelRequested: boolean
  controller?: AbortController
  failures: Array<{ fileName: string, error: string }>
}

const attachmentCopyBatches = new Map<string, AttachmentCopyBatch>()

/**
 * @description 请求取消单次附件复制批次；当前文件流中止，尚未开始的文件不再复制。
 * @param batchId 附件复制批次标识。
 * @returns 取消请求是否命中仍在运行的批次。
 * @remarks 已完成的文件与批次创建的目录保留；批次已结束时返回 ok。
 */
export function cancelAttachmentCopy(batchId: string): Json {
  const batch = attachmentCopyBatches.get(batchId)
  if (!batch)
    return { ok: true, cancelled: false }
  batch.cancelRequested = true
  batch.controller?.abort()
  return { ok: true, cancelled: true }
}

/**
 * @description 目标路径去重：已存在同名时追加 " (n)" 序号。
 */
function uniqueTarget(folder: string, name: string): string {
  const direct = join(folder, name)
  if (!existsSync(direct))
    return direct
  const i = name.lastIndexOf('.')
  const stem = i > 0
    ? name.slice(0, i)
    : name
  const ext = i > 0
    ? name.slice(i)
    : ''
  let n = 1
  while (existsSync(join(folder, `${stem} (${n})${ext}`))) n++
  return join(folder, `${stem} (${n})${ext}`)
}

/**
 * @description 创建附件目标子目录，并拒绝沿途的符号链接。
 * @param root 论文附件根目录。
 * @param parts 目标目录的安全路径片段。
 * @returns 已确认位于普通目录链中的目标目录。
 */
function ensureAttachmentDirectory(root: string, parts: string[]): string {
  let current = root
  for (const part of parts) {
    current = join(current, part)
    try {
      const stat = lstatSync(current)
      if (!stat.isDirectory() || stat.isSymbolicLink())
        throw new Error('附件目标目录无效')
    }
    catch (e) {
      const code = (e as NodeJS.ErrnoException).code
      if (code === 'EEXIST') {
        const stat = lstatSync(current)
        if (!stat.isDirectory() || stat.isSymbolicLink())
          throw new Error('附件目标目录无效')
        continue
      }
      if (code !== 'ENOENT')
        throw e
      mkdirSync(current)
    }
  }
  return current
}

/**
 * @description 校验并把外部文件流式复制进附件夹：复制完成才落附件行，批次事件携带取消状态与失败摘要。
 * @param core 存储上下文。
 * @param id 论文 id。
 * @param sources 待入库的外部文件与附件目标相对路径；无效路径与非普通文件进入 skipped。
 * @param directories 待创建的附件子目录相对路径。
 * @param emit 事件广播（attach-copy-started/progress/done/failed/batch-done/batch-cancelled）。
 * @returns 即时摘要（queued/skipped/directoriesCreated/folder/batchId），复制在后台按论文串行推进。
 * @remarks 同一论文的复制链排队执行，目标名在复制时刻现算；存储迁移冻结后放弃后续批次。
 */
export function attachFile(
  core: Core,
  id: string,
  sources: AttachmentSource[],
  directories: string[],
  emit: Emitter,
): Json {
  if (!paperExists(core.handle, id))
    throw new Error('论文不存在')
  const folder = resolveFolder(core, id)
  mkdirSync(folder, { recursive: true })
  const skipped: Json[] = []
  const directorySet = new Set(directories)
  const uniqueDirectories = Array.from(directorySet)
  const directoryParts = uniqueDirectories.map((directory) => {
    const parts = directory.replace(/\\/g, '/').split('/')
    if (
      !directory
      || parts.some(part => isUnsafePathPart(part) || part.startsWith('.') || hasReservedFileChar(part))
    ) {
      throw new TypeError('附件目录路径无效')
    }
    attachmentPath(core, id, parts.join('/'))
    return parts
  })
  let directoriesCreated = 0
  for (const parts of directoryParts) {
    const destination = join(folder, ...parts)
    const existed = existsSync(destination)
    ensureAttachmentDirectory(folder, parts)
    if (!existed)
      directoriesCreated++
  }
  const jobs: Array<{ src: string, parts: string[] }> = []
  for (const source of sources) {
    const { sourcePath, relativePath } = source
    const parts = relativePath.replace(/\\/g, '/').split('/')
    const name = parts.at(-1) ?? ''
    if (
      !isAbsolute(sourcePath)
      || !relativePath
      || parts.some(part => isUnsafePathPart(part) || part.startsWith('.') || hasReservedFileChar(part))
      || sourcePath.split(/[\\/]/).pop() !== name
    ) {
      skipped.push({ path: sourcePath, reason: '附件路径无效' })
      continue
    }
    let sourceStat
    try {
      sourceStat = lstatSync(sourcePath)
    }
    catch {
      skipped.push({ path: sourcePath, reason: '文件不存在' })
      continue
    }
    if (!sourceStat.isFile() || sourceStat.isSymbolicLink()) {
      skipped.push({ path: sourcePath, reason: '来源不是普通文件' })
      continue
    }
    try {
      attachmentPath(core, id, parts.join('/'))
    }
    catch {
      skipped.push({ path: sourcePath, reason: '附件路径无效' })
      continue
    }
    jobs.push({ src: sourcePath, parts })
  }

  const batchId = jobs.length > 0
    ? randomUUID()
    : undefined
  const batch: AttachmentCopyBatch | undefined = batchId
    ? { cancelRequested: false, failures: [] }
    : undefined
  if (batchId && batch) {
    attachmentCopyBatches.set(batchId, batch)
    emit('attach-copy-started', {
      itemId: id,
      batchId,
      fileName: jobs[0].parts.join('/'),
    })
  }

  const copyChain = async (): Promise<void> => {
    for (let i = 0; i < jobs.length; i++) {
      if (batch?.cancelRequested)
        break
      // 迁移冻结期放弃后续批次（本批已入队不再补发）：复制链是 IPC 之外的后台写链，
      // 冻结感知走 infra/freeze 统一门；已在途的单文件复制由迁移核对兜底
      if (isStorageFrozen()) {
        attLog.info(`存储迁移冻结，附件复制链提前收束（跳过 ${jobs.length - i} 个）`)
        batch?.failures.push({
          fileName: jobs[i].parts.join('/'),
          error: '存储迁移期间复制已停止',
        })
        break
      }
      const job = jobs[i]
      const { src, parts } = job
      const folders = parts.slice(0, -1)
      const sourceName = parts[parts.length - 1]
      let temporaryDirectory = ''
      let publishedPath = ''
      let fileName = parts.join('/')
      const controller = new AbortController()
      if (batch)
        batch.controller = controller
      try {
        const destinationFolder = ensureAttachmentDirectory(folder, folders)
        const total = statSync(src).size
        // 附件扫描忽略点目录，避免在流式复制完成前登记文件。
        temporaryDirectory = await mkdtemp(join(destinationFolder, '.paperbrain-copy-'))
        const temporaryPath = join(temporaryDirectory, 'file')
        let received = 0
        let lastEmit = performance.now()
        const meter = new Transform({
          transform(chunk: Buffer, _encoding, callback) {
            received += chunk.length
            const now = performance.now()
            if (now - lastEmit >= 200) {
              lastEmit = now
              emit('attach-copy-progress', {
                itemId: id,
                batchId,
                fileName,
                received,
                total,
              })
            }
            callback(null, chunk)
          },
        })
        emit('attach-copy-progress', {
          itemId: id,
          batchId,
          fileName,
          received,
          total,
        })
        await pipeline(createReadStream(src), meter, createWriteStream(temporaryPath), {
          signal: controller.signal,
        })
        if (batch?.cancelRequested)
          continue

        // 发布前再计算重名序号，覆盖复制期间新出现的同名文件这一情况。
        const target = uniqueTarget(destinationFolder, sourceName)
        const name = basename(target)
        fileName = [...folders, name].join('/')
        attachmentPath(core, id, fileName)
        renameSync(temporaryPath, target)
        publishedPath = target
        insertAttachment(core.handle, id, extname(name).slice(1).toLowerCase(), fileName)
        publishedPath = ''
        emit('attach-copy-done', {
          itemId: id,
          batchId,
          fileName,
          size: received,
        })
      }
      catch (e) {
        const reason = String((e as Error)?.message ?? e)
        if (batch?.cancelRequested)
          continue
        batch?.failures.push({ fileName, error: reason })
        attLog.warn(`附件复制失败：item=${id} file=${fileName}：${reason}`)
        if (publishedPath) {
          try {
            rmSync(publishedPath, { force: true })
          }
          catch (cleanupError) {
            attLog.warn(`附件复制失败后的残留清理失败：${publishedPath}：${String((cleanupError as Error)?.message ?? cleanupError)}`)
          }
        }
        emit('attach-copy-failed', {
          itemId: id,
          batchId,
          fileName,
          error: reason,
        })
      }
      finally {
        if (batch?.controller === controller)
          batch.controller = undefined
        if (temporaryDirectory) {
          await remove(temporaryDirectory).catch((e: unknown) => {
            attLog.warn(`附件复制临时目录清理失败：${temporaryDirectory}：${String((e as Error)?.message ?? e)}`)
          })
        }
      }
    }
    if (batchId && batch) {
      emit(batch.cancelRequested ? 'attach-copy-batch-cancelled' : 'attach-copy-batch-done', {
        itemId: id,
        batchId,
        failures: batch.failures,
      })
      attachmentCopyBatches.delete(batchId)
    }
  }
  // 并发 attach_file 各链按条目排队：目标名去重只查磁盘，不排队则两链会撞同名目标互相覆盖
  const prev = attachChains.get(id) ?? Promise.resolve()
  const next = prev.then(copyChain, copyChain).catch((e) => {
    attLog.error(`附件复制链异常: item=${id}: ${String((e as Error)?.message ?? e)}`)
  })
  attachChains.set(id, next)
  void next.finally(() => {
    if (attachChains.get(id) === next)
      attachChains.delete(id)
  })

  return {
    queued: jobs.length,
    batchId,
    skipped,
    folder,
    directoriesCreated,
  }
}

/* ---------- 附件文件读取 ---------- */

/**
 * @description 读取附件原始字节（阅读窗 pdf.js 用）。
 * @param core 存储上下文。
 * @param id 论文 id。
 * @param name 附件相对路径。
 * @returns 文件字节。
 * @remarks 仅放行附件夹内相对路径；路径与存在性各做一道边界校验；异步读避免大文件阻塞主进程。
 */
export async function readPdf(core: Core, id: string, name: string): Promise<Buffer> {
  const path = attachmentPath(core, id, name)
  if (!existsSync(path))
    throw new Error(`文件不存在：${name}`)
  return readFile(path)
}

/* ---------- 文本附件读写与新建 ---------- */

/**
 * @description 读取文本附件的完整 UTF-8 内容。
 * @param core 存储上下文。
 * @param id 论文 id。
 * @param name 附件相对路径。
 * @returns 文件文本。
 * @remarks 仅接受文本附件扩展名，文件名与磁盘存在性各做一道边界校验。
 */
export function readText(core: Core, id: string, name: string): string {
  if (!isTextAttachment(name))
    throw new Error('仅支持笔记、画布和白板附件')
  const path = attachmentPath(core, id, name)
  if (!existsSync(path))
    throw new Error(`文件不存在：${name}`)
  return readFileSync(path, 'utf8')
}

/**
 * @description 把编辑器内容写回文本附件文件（自动保存链路）。
 * @param core 存储上下文。
 * @param id 论文 id。
 * @param name 附件相对路径。
 * @param content 编辑器产出的完整文本串。
 * @returns 写入成功标志。
 * @remarks 须已登记为附件，防止写入未纳管路径。
 */
export function writeText(core: Core, id: string, name: string, content: string): Json {
  if (!isTextAttachment(name))
    throw new Error('仅支持笔记、画布和白板附件')
  const path = attachmentPath(core, id, name)
  const row = getAttachmentByItem(core.handle, id, name)
  if (!row)
    throw new Error('附件不存在')
  writeFileSync(path, content, 'utf8')
  return { ok: true }
}

/**
 * @description 新建笔记：自动命名「笔记.md」（重名追加序号）、建空文件并登记为附件。
 * @param core 存储上下文。
 * @param id 论文 id。
 * @returns 实际文件名，渲染层据此直接进入阅读窗编辑。
 */
export function createNote(core: Core, id: string): Json {
  if (!paperExists(core.handle, id))
    throw new Error('论文不存在')
  const folder = resolveFolder(core, id)
  mkdirSync(folder, { recursive: true })
  const target = uniqueTarget(folder, '笔记.md')
  const name = target.split(/[\\/]/).pop() ?? '笔记.md'
  writeFileSync(target, '', 'utf8')
  insertAttachment(core.handle, id, 'md', name)
  return { ok: true, name }
}

/**
 * @description excalidraw 空画布初始 scene（官方文件格式：elements 空 + appState/files 空对象）。
 */
export const EMPTY_SCENE
  = '{"type":"excalidraw","version":2,"source":"PaperBrain","elements":[],"appState":{},"files":{}}'

/**
 * @description 缺省画布文件名（手动新建与 agent 缺省寻址同源，重名自动追加序号）。
 */
export const DEFAULT_CANVAS_NAME = '画布.excalidraw'

/**
 * @description 新建画布：自动命名「画布.excalidraw」（重名追加序号）、写入空 scene 并登记为附件。
 * @param core 存储上下文。
 * @param id 论文 id。
 * @returns 实际文件名，渲染层据此直接进入阅读窗编辑。
 */
export function createCanvas(core: Core, id: string): Json {
  if (!paperExists(core.handle, id))
    throw new Error('论文不存在')
  const folder = resolveFolder(core, id)
  mkdirSync(folder, { recursive: true })
  const target = uniqueTarget(folder, DEFAULT_CANVAS_NAME)
  const name = target.split(/[\\/]/).pop() ?? DEFAULT_CANVAS_NAME
  writeFileSync(target, EMPTY_SCENE, 'utf8')
  insertAttachment(core.handle, id, 'excalidraw', name)
  return { ok: true, name }
}

/**
 * @description 新建 JSON Canvas 白板附件，并返回去重后的文件名。
 * @param core 存储上下文。
 * @param id 论文 ID。
 * @returns 实际文件名，渲染层据此直接进入阅读窗。
 */
export function createWhiteboard(core: Core, id: string): Json {
  if (!paperExists(core.handle, id))
    throw new Error('论文不存在')
  const folder = resolveFolder(core, id)
  mkdirSync(folder, { recursive: true })
  const target = uniqueTarget(folder, `白板.${JSON_CANVAS_EXT}`)
  const name = basename(target)
  writeFileSync(target, `${JSON.stringify({
    nodes: [],
    edges: [],
  }, null, 2)}\n`, { encoding: 'utf8', flag: 'wx' })
  try {
    insertAttachment(core.handle, id, JSON_CANVAS_EXT, name)
  }
  catch (error) {
    try {
      rmSync(target, { force: true })
    }
    catch (cleanupError) {
      attLog.warn('清理未登记的白板附件失败', cleanupError)
    }
    throw error
  }
  return { ok: true, name }
}

/**
 * @description 附件改名：磁盘改名成功后更新行；行更新失败时回滚磁盘改名。
 * @remarks 提交点在 DB——磁盘改名先行属于可回滚暂存，任一失败都保持行与文件同名。
 */
export function renameAttachment(core: Core, id: string, oldName: string, newName: string): Json {
  if (isUnsafePathPart(newName))
    return { error: '文件名非法' }
  const parent = oldName.includes('/')
    ? oldName.slice(0, oldName.lastIndexOf('/') + 1)
    : ''
  const nextName = `${parent}${newName}`
  let src: string
  let dst: string
  try {
    src = attachmentPath(core, id, oldName)
    dst = attachmentPath(core, id, nextName)
  }
  catch {
    return { error: '文件名非法' }
  }
  if (oldName === nextName)
    return { ok: true, name: nextName }
  const row = getAttachmentByItem(core.handle, id, oldName)
  if (!row)
    return { error: '附件不存在' }
  if (existsSync(dst))
    return { error: '已存在同名文件' }
  try {
    renameSync(src, dst)
  }
  catch (e) {
    return {
      error: String(e),
    }
  }
  try {
    renameAttachmentRow(core.handle, row.id, nextName)
  }
  catch (e) {
    try {
      renameSync(dst, src)
    }
    catch (re) {
      attLog.error(`附件改名行更新失败且回滚失败: ${src} -> ${dst}: ${String((re as Error)?.message ?? re)}`)
    }
    return {
      error: String(e),
    }
  }
  return { ok: true, name: nextName }
}

/**
 * @description 把单个附件移动到该论文的子文件夹并保留附件记录 id。
 * @param deps 附件业务依赖。
 * @param id 论文 id。
 * @param oldName 附件根目录内的旧相对路径。
 * @param folderName 目标子文件夹相对路径。
 * @param ignoredLatexWorkspaceRoot 判定阅读标签占用时放行的 LaTeX 工作区根。
 * @returns 新附件相对路径；附件正在阅读、同名或路径无效时返回 error，提取路径改写失败时附 warning。
 * @remarks 磁盘移动成功后更新附件行；行更新失败时回滚磁盘移动。
 */
export function moveAttachment(
  deps: AttachmentDeps,
  id: string,
  oldName: string,
  folderName: string,
  ignoredLatexWorkspaceRoot?: string,
): Json {
  if (deps.usage.isDocTabOpen(id, oldName, ignoredLatexWorkspaceRoot)) {
    return { error: '该附件正在阅读，请先关闭相关标签' }
  }
  const oldPath = attachmentPath(deps.core, id, oldName)
  const result = moveEntry(deps.core, id, oldName, folderName)
  if (result && !('error' in result) && typeof result.name === 'string') {
    const newPath = attachmentPath(deps.core, id, result.name)
    try {
      deps.hooks.rewritePdfPath(deps.core.localHandle, oldPath, newPath)
    }
    catch (e) {
      const message = String((e as Error)?.message ?? e)
      attLog.error(`附件移动后提取任务路径更新失败: item=${id} file=${result.name}: ${message}`)
      return { ...result, warning: '附件已移动，但部分提取任务路径未更新' }
    }
  }
  return result
}

/**
 * @description 把单个附件移动到该论文的子文件夹并同步附件行。
 * @param core 存储上下文。
 * @param id 论文 id。
 * @param oldName 附件根目录内的旧相对路径。
 * @param folderName 目标子文件夹相对路径。
 * @returns 新附件相对路径；同名或路径无效时返回 error。
 * @remarks 磁盘移动成功后更新附件行；行更新失败时回滚磁盘移动。
 */
function moveEntry(core: Core, id: string, oldName: string, folderName: string): Json {
  const oldParts = oldName.split('/')
  const folderParts = folderName
    ? folderName.split('/')
    : []
  if (
    !oldName
    || oldParts.some(part => part.startsWith('.'))
    || folderParts.some(part => part.startsWith('.'))
  ) {
    return { error: '附件路径非法' }
  }
  let source: string
  let destination: string
  let targetFolder: string
  const fileName = oldParts.at(-1) ?? ''
  const nextName = folderName
    ? `${folderName}/${fileName}`
    : fileName
  try {
    source = attachmentPath(core, id, oldName)
    destination = attachmentPath(core, id, nextName)
    targetFolder = folderName
      ? attachmentPath(core, id, folderName)
      : resolveFolder(core, id)
  }
  catch {
    return { error: '附件路径非法' }
  }
  const row = getAttachmentByItem(core.handle, id, oldName)
  if (!row)
    return { error: '附件不存在' }
  if (oldName === nextName)
    return { ok: true, name: nextName }
  try {
    if (!lstatSync(source).isFile())
      return { error: '附件不是普通文件' }
  }
  catch {
    return { error: '附件文件不存在' }
  }
  try {
    if (!lstatSync(targetFolder).isDirectory())
      return { error: '目标不是文件夹' }
  }
  catch {
    return { error: '目标文件夹不存在' }
  }
  try {
    lstatSync(destination)
    return { error: '目标文件夹已存在同名文件' }
  }
  catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') {
      return {
        error: String(e),
      }
    }
  }
  if (getAttachmentByItem(core.handle, id, nextName)) {
    return { error: '目标文件夹已存在同名附件记录' }
  }
  try {
    renameSync(source, destination)
  }
  catch (e) {
    return {
      error: String((e as Error)?.message ?? e),
    }
  }
  try {
    renameAttachmentRow(core.handle, row.id, nextName)
  }
  catch (e) {
    try {
      renameSync(destination, source)
    }
    catch (rollbackError) {
      const message = String((rollbackError as Error)?.message ?? rollbackError)
      attLog.error(`附件移动数据库失败且文件回滚失败: ${source} -> ${destination}: ${message}`)
      return { error: `附件记录更新失败，且文件回滚失败：${message}` }
    }
    return {
      error: String((e as Error)?.message ?? e),
    }
  }
  return { ok: true, name: nextName }
}

/**
 * @description 将附件子文件夹移动到另一个附件目录并同步后代记录。
 * @param deps 附件业务依赖。
 * @param id 论文 id。
 * @param folderName 附件夹内的源目录相对路径。
 * @param targetFolderName 目标目录相对路径，空串表示附件根目录。
 * @param ignoredLatexWorkspaceRoot 判定阅读标签占用时放行的 LaTeX 工作区根。
 * @returns 新目录相对路径；目标冲突、路径无效、移动失败或有文件正在阅读时返回 error，提取路径改写失败时附 warning。
 * @remarks 数据库更新失败时会尝试回滚磁盘目录移动。
 */
export function moveAttachmentFolder(
  deps: AttachmentDeps,
  id: string,
  folderName: string,
  targetFolderName: string,
  ignoredLatexWorkspaceRoot?: string,
): Json {
  const oldPath = attachmentPath(deps.core, id, folderName)
  const descendants = (listAttachmentRows(deps.core.handle, id) as Array<{ fileName: string }>)
    .filter(row => row.fileName.startsWith(`${folderName}/`))
  if (descendants.some(row => deps.usage.isDocTabOpen(id, row.fileName, ignoredLatexWorkspaceRoot))) {
    return { error: '该文件夹内有附件正在阅读，请先关闭相关标签' }
  }
  const result = moveFolderEntry(deps.core, id, folderName, targetFolderName)
  if (!('error' in result) && typeof result.name === 'string') {
    const newPath = attachmentPath(deps.core, id, result.name)
    try {
      deps.hooks.rewritePdfPathPrefix(deps.core.localHandle, `${oldPath}${sep}`, `${newPath}${sep}`)
    }
    catch (e) {
      const message = String((e as Error)?.message ?? e)
      attLog.error(`工作区文件夹移动后提取路径更新失败: item=${id} folder=${result.name}: ${message}`)
      return { ...result, warning: '目录已移动，但部分附件任务路径未更新' }
    }
  }
  return result
}

/**
 * @description 将附件子文件夹移动到另一个附件目录并同步后代记录。
 * @param core 存储上下文。
 * @param id 论文 id。
 * @param folderName 附件夹内的源目录相对路径。
 * @param targetFolderName 目标目录相对路径，空串表示附件根目录。
 * @returns 新目录相对路径；目标冲突、路径无效或移动失败时返回 error。
 * @remarks 数据库更新失败时会尝试回滚磁盘目录移动。
 */
function moveFolderEntry(
  core: Core,
  id: string,
  folderName: string,
  targetFolderName: string,
): Json {
  const sourceParts = folderName.split('/')
  const targetParts = targetFolderName
    ? targetFolderName.split('/')
    : []
  if (
    !folderName
    || sourceParts.some(part => isUnsafePathPart(part) || part.startsWith('.'))
    || targetParts.some(part => isUnsafePathPart(part) || part.startsWith('.'))
  ) {
    return { error: '文件夹路径非法' }
  }
  const name = sourceParts.at(-1) ?? ''
  const nextFolder = targetFolderName
    ? `${targetFolderName}/${name}`
    : name
  if (
    targetFolderName === folderName
    || targetFolderName.startsWith(`${folderName}/`)
  ) {
    return { error: '文件夹不能移动到自身或其子文件夹' }
  }

  let source: string
  let destination: string
  let targetFolder: string
  try {
    source = attachmentPath(core, id, folderName)
    destination = attachmentPath(core, id, nextFolder)
    targetFolder = targetFolderName
      ? attachmentPath(core, id, targetFolderName)
      : resolveFolder(core, id)
  }
  catch {
    return { error: '文件夹路径非法' }
  }
  try {
    if (!lstatSync(source).isDirectory())
      return { error: '源路径不是文件夹' }
    if (!lstatSync(targetFolder).isDirectory())
      return { error: '目标路径不是文件夹' }
  }
  catch {
    return { error: '源文件夹或目标文件夹不存在' }
  }
  if (folderName === nextFolder)
    return { ok: true, name: nextFolder }
  if (existsSync(destination))
    return { error: '目标文件夹已存在同名条目' }
  const rows = listAttachmentRows(core.handle, id) as Array<{ fileName: string }>
  const sourcePrefix = `${folderName}/`
  const targetPrefix = `${nextFolder}/`
  if (rows.some(row =>
    !row.fileName.startsWith(sourcePrefix)
    && (row.fileName === nextFolder || row.fileName.startsWith(targetPrefix)),
  )) {
    return { error: '目标位置已存在附件记录' }
  }

  try {
    renameSync(source, destination)
  }
  catch (e) {
    return {
      error: String((e as Error)?.message ?? e),
    }
  }
  try {
    renameAttachmentFolderRows(core.handle, id, folderName, nextFolder)
  }
  catch (e) {
    try {
      renameSync(destination, source)
    }
    catch (rollbackError) {
      const message = String((rollbackError as Error)?.message ?? rollbackError)
      attLog.error(`子文件夹移动后记录更新失败且目录回滚失败: ${source} -> ${destination}: ${message}`)
      return { error: `附件记录更新失败，且目录回滚失败：${message}` }
    }
    return {
      error: String((e as Error)?.message ?? e),
    }
  }
  return { ok: true, name: nextFolder }
}

/**
 * @description 重命名附件子目录并同步更新所有后代附件路径。
 * @param deps 附件业务依赖。
 * @param id 论文 id。
 * @param folderName 附件夹内的旧目录相对路径。
 * @param newName 新目录名（单个路径片段）。
 * @param ignoredLatexWorkspaceRoot 判定阅读标签占用时放行的 LaTeX 工作区根。
 * @returns 新目录相对路径；目标目录冲突、登记路径冲突或有文件正在阅读时返回 error，提取路径改写失败时附 warning。
 * @remarks 先重命名磁盘目录，再事务更新附件行；数据库失败时回滚目录名。
 */
export function renameAttachmentFolder(
  deps: AttachmentDeps,
  id: string,
  folderName: string,
  newName: string,
  ignoredLatexWorkspaceRoot?: string,
): Json {
  const oldPath = attachmentPath(deps.core, id, folderName)
  const descendants = (listAttachmentRows(deps.core.handle, id) as Array<{ fileName: string }>)
    .filter(row => row.fileName.startsWith(`${folderName}/`))
  if (descendants.some(row => deps.usage.isDocTabOpen(id, row.fileName, ignoredLatexWorkspaceRoot))) {
    return { error: '该文件夹内有附件正在阅读，请先关闭相关标签' }
  }
  const result = renameFolderEntry(deps.core, id, folderName, newName)
  if (result && !('error' in result) && typeof result.name === 'string') {
    const newPath = attachmentPath(deps.core, id, result.name)
    try {
      deps.hooks.rewritePdfPathPrefix(
        deps.core.localHandle,
        `${oldPath}${sep}`,
        `${newPath}${sep}`,
      )
    }
    catch (e) {
      const message = String((e as Error)?.message ?? e)
      attLog.error(`子文件夹改名后提取任务路径更新失败: item=${id} folder=${result.name}: ${message}`)
      return { ...result, warning: '目录已改名，但部分提取任务路径未更新' }
    }
  }
  return result
}

/**
 * @description 重命名附件子目录并同步更新所有后代附件路径。
 * @param core 存储上下文。
 * @param id 论文 id。
 * @param folderName 附件夹内的旧目录相对路径。
 * @param newName 新目录名（单个路径片段）。
 * @returns 新目录相对路径；目标目录或登记路径冲突时返回 error。
 * @remarks 先重命名磁盘目录，再事务更新附件行；数据库失败时回滚目录名。
 */
function renameFolderEntry(core: Core, id: string, folderName: string, newName: string): Json {
  const parts = folderName.split('/')
  if (
    !folderName
    || parts.some(part => part.startsWith('.'))
    || isUnsafePathPart(newName)
    || newName.startsWith('.')
  ) {
    return { error: '文件夹名称非法' }
  }
  const parent = folderName.includes('/')
    ? folderName.slice(0, folderName.lastIndexOf('/'))
    : ''
  const nextFolder = parent
    ? `${parent}/${newName}`
    : newName
  let source: string
  let destination: string
  try {
    source = attachmentPath(core, id, folderName)
    destination = attachmentPath(core, id, nextFolder)
  }
  catch {
    return { error: '文件夹路径非法' }
  }
  let sourceStat
  try {
    sourceStat = lstatSync(source)
  }
  catch {
    return { error: '子文件夹不存在' }
  }
  if (!sourceStat.isDirectory())
    return { error: '目标不是文件夹' }
  if (folderName === nextFolder)
    return { ok: true, name: nextFolder }
  if (existsSync(destination))
    return { error: '同名子文件夹已存在' }

  try {
    renameSync(source, destination)
  }
  catch (e) {
    return {
      error: String((e as Error)?.message ?? e),
    }
  }
  try {
    renameAttachmentFolderRows(core.handle, id, folderName, nextFolder)
  }
  catch (e) {
    try {
      renameSync(destination, source)
    }
    catch (rollbackError) {
      const rollbackMessage = String((rollbackError as Error)?.message ?? rollbackError)
      attLog.error(`子文件夹重命名数据库失败且目录回滚失败: ${source} -> ${destination}: ${rollbackMessage}`)
      return { error: `附件记录更新失败，且目录回滚失败：${rollbackMessage}` }
    }
    return {
      error: String((e as Error)?.message ?? e),
    }
  }
  return { ok: true, name: nextFolder }
}

/**
 * @description 删除附件子文件夹，清理后代附件行与本机提取数据。
 * @param deps 附件业务依赖。
 * @param id 论文 id。
 * @param folderName 附件夹内的目录相对路径。
 * @param permanent 是否直接永久删除。
 * @param ignoredLatexWorkspaceRoot 判定阅读标签占用时放行的 LaTeX 工作区根。
 * @returns 成功结果；路径非法、目标不存在、有文件正在阅读或文件删除失败时返回 error。
 * @remarks 永久模式直接删除文件夹；普通模式会将文件夹移入系统回收站。主附件被删后提升剩余最早 PDF 并补提取。
 */
export async function deleteAttachmentFolder(
  deps: AttachmentDeps,
  id: string,
  folderName: string,
  permanent: boolean,
  ignoredLatexWorkspaceRoot?: string,
): Promise<Json> {
  if (!folderName || folderName.split('/').some(part => part.startsWith('.'))) {
    return { error: '文件夹路径非法' }
  }
  try {
    attachmentPath(deps.core, id, folderName)
  }
  catch {
    return { error: '文件夹路径非法' }
  }
  const descendants = (listAttachmentRows(deps.core.handle, id) as Array<{
    id: string
    fileName: string
    isMain: boolean
  }>).filter(row => row.fileName.startsWith(`${folderName}/`))
  if (descendants.some(row => deps.usage.isDocTabOpen(id, row.fileName, ignoredLatexWorkspaceRoot))) {
    return { error: '该文件夹内有附件正在阅读，请先关闭相关标签' }
  }
  const wasMain = descendants.some(row => row.isMain)
  for (const row of descendants) {
    deps.hooks.cancelForFile(id, row.fileName)
    deps.trans.cancel(row.id)
  }
  const result = await deleteFolderEntry(deps.core, id, folderName, permanent)
  if (result && 'error' in result) {
    deps.hooks.onAttachmentsChanged(id)
    return result
  }

  for (const row of descendants) {
    deps.extractor.purgeAttachmentData(row.id)
    deps.hooks.removeSourceDir(deps.core, id, row.id)
  }
  deps.emit('figures-removed', { paperId: id })
  deps.emit('attachments-changed', { paperId: id })
  if (wasMain) {
    const promoted = getMainAttachment(deps.core.handle, id) as { ext?: string } | null
    if (promoted?.ext === 'pdf')
      deps.hooks.onAttachmentsChanged(id)
    deps.emit('server-changed', null)
  }
  return result
}

/**
 * @description 删除附件子文件夹的磁盘内容并清理其后代附件记录。
 * @param core 存储上下文。
 * @param id 论文 id。
 * @param folderName 附件夹内的目录相对路径。
 * @param permanent 是否直接永久删除。
 * @returns 成功结果；路径、目标或文件删除失败时返回 error。
 * @remarks 永久模式直接删除文件夹；普通模式会将文件夹移入系统回收站。
 */
async function deleteFolderEntry(
  core: Core,
  id: string,
  folderName: string,
  permanent: boolean,
): Promise<Json> {
  const parts = folderName.split('/')
  if (!folderName || parts.some(part => part.startsWith('.'))) {
    return { error: '文件夹路径非法' }
  }

  let path: string
  try {
    path = attachmentPath(core, id, folderName)
    const attachmentRoot = realpathSync(attachmentsRoot(core.dataDir))
    const itemRoot = realpathSync(resolveFolder(core, id))
    const folderRealPath = realpathSync(path)
    const itemRelative = relative(attachmentRoot, itemRoot)
    const folderRelative = relative(itemRoot, folderRealPath)
    if (
      !itemRelative
      || itemRelative.startsWith('..')
      || isAbsolute(itemRelative)
      || !folderRelative
      || folderRelative.startsWith('..')
      || isAbsolute(folderRelative)
      || !lstatSync(path).isDirectory()
    ) {
      return { error: '目标不是有效的附件文件夹' }
    }
  }
  catch {
    return { error: '子文件夹不存在' }
  }

  const prefix = `${folderName}/`
  const descendants = (listAttachmentRows(core.handle, id) as Array<{ fileName: string }>).filter(
    row => row.fileName.startsWith(prefix),
  )
  try {
    if (permanent) {
      await remove(path)
    }
    else {
      const { default: trash } = await import('trash')
      await trash(path)
    }
  }
  catch (e) {
    const message = String((e as Error)?.message ?? e)
    attLog.warn(`附件文件夹删除失败: ${path}: ${message}`)
    return { error: `${permanent ? '永久删除' : '移入系统回收站'}失败：${message}` }
  }

  try {
    deleteAttachmentFolderRows(core.handle, id, folderName)
    attLog.info(`附件文件夹删除完成: item=${id} folder=${folderName} count=${descendants.length} permanent=${permanent}`)
    return { ok: true }
  }
  catch (e) {
    const message = String((e as Error)?.message ?? e)
    attLog.error(`附件文件夹已删除但记录清理失败: item=${id} folder=${folderName} permanent=${permanent}: ${message}`)
    return { error: `文件夹已删除，但附件记录清理失败：${message}` }
  }
}

/**
 * @description 删除附件文件，清理附件行与本机提取数据，并广播文库变更。
 * @param deps 附件业务依赖。
 * @param id 论文 id。
 * @param name 附件相对路径。
 * @param permanent 是否直接永久删除。
 * @returns 成功结果；文件名非法、附件不存在或文件删除失败时返回 error 或带 warning 的成功态。
 * @remarks 永久模式先删除文件再清理记录；普通模式先清理记录，再尝试移入系统回收站。主附件被删后提升剩余最早 PDF 并补提取。
 */
export async function deleteAttachment(
  deps: AttachmentDeps,
  id: string,
  name: string,
  permanent: boolean,
): Promise<Json> {
  const before = getAttachmentByItem(deps.core.handle, id, name) as { isMain?: boolean } | null
  const wasMain = before?.isMain === true
  const attachmentId = deps.hooks.cancelForFile(id, name)
  if (attachmentId)
    deps.trans.cancel(attachmentId)
  const result = await deleteFileEntry(deps.core, id, name, permanent)
  const ok = !result || !('error' in result)
  if (ok && !wasMain)
    deps.emit('attachments-changed', { paperId: id })
  if (ok && attachmentId) {
    // 本机表随删（extract_tasks/layout_page_cache 跨库无 FK 级联）
    deps.extractor.purgeAttachmentData(attachmentId)
    deps.hooks.removeSourceDir(deps.core, id, attachmentId)
    // 通知渲染层：该附件的图表登记行已删、目录已清，需重取图表列表（侧边栏即时消失）
    deps.emit('figures-removed', { paperId: id })
  }
  // 删掉的是主文件：删除流程已把剩余最早 PDF 提升为主，这里为新主按设置重新提取
  if (ok && wasMain) {
    const promoted = getMainAttachment(deps.core.handle, id) as { ext?: string } | null
    if (promoted?.ext === 'pdf')
      deps.hooks.onAttachmentsChanged(id)
    deps.emit('server-changed', null)
  }
  return result
}

/**
 * @description 删除附件文件并清理附件记录。
 * @param core 存储上下文。
 * @param id 论文 id。
 * @param name 附件相对路径。
 * @param permanent 是否直接永久删除。
 * @returns 成功结果；文件删除或附件记录不存在时返回 error。
 * @remarks 永久模式先删除文件再清理记录；普通模式先清理记录，再尝试移入系统回收站。
 */
async function deleteFileEntry(
  core: Core,
  id: string,
  name: string,
  permanent: boolean,
): Promise<Json> {
  let path: string
  try {
    path = attachmentPath(core, id, name)
  }
  catch {
    return { error: '文件名非法' }
  }
  const row = getAttachmentByItem(core.handle, id, name)
  if (!row)
    return { error: '附件不存在' }
  if (permanent) {
    try {
      await remove(path)
    }
    catch (e) {
      return { error: `永久删除失败：${String((e as Error)?.message ?? e)}` }
    }
    deleteAttachmentRow(core.handle, row.id)
    if (row.isMain) {
      const candidate = firstPdfAttachment(core.handle, id)
      if (candidate)
        switchMainAttachment(core.handle, id, String(candidate.id))
    }
    attLog.info(`附件永久删除完成: item=${id} attachment=${row.id} count=1`)
    return { ok: true }
  }
  deleteAttachmentRow(core.handle, row.id)
  // 删除的是主附件时，把剩余最早 PDF 提升为主（无剩余 PDF 则进入无主态）
  if (row.isMain) {
    const candidate = firstPdfAttachment(core.handle, id)
    if (candidate)
      switchMainAttachment(core.handle, id, String(candidate.id))
  }
  let purged = true
  return import('trash')
    .then(({ default: trash }) => trash(path))
    .catch((e) => {
      try {
        rmSync(path, { force: true })
        attLog.warn(`附件移入回收站失败，已直接删除: ${path}: ${String((e as Error)?.message ?? e)}`)
      }
      catch (re) {
        purged = false
        attLog.warn(`附件删除失败（行已删，残留孤儿文件）: ${path}: ${String((re as Error)?.message ?? re)}`)
      }
    })
    .then(() => {
      if (purged) {
        attLog.info(`附件删除完成: item=${id} attachment=${row.id} count=1`)
        return { ok: true }
      }
      return { ok: true, warning: '文件删除失败，已残留孤儿文件（下次启动会被重新登记）' }
    })
}

/**
 * @description 在系统资源管理器中定位附件文件或打开附件目录。
 * @param core 存储上下文。
 * @param id 论文 id。
 * @param name 附件相对路径；目录目标为空串时表示该论文附件目录。
 * @param target 文件定位或目录打开方式，缺省为文件。
 * @returns 成功结果；路径无效、目标不存在或目录无法打开时返回 error。
 */
export async function revealAttachment(
  core: Core,
  id: string,
  name: string,
  target: AttachmentRevealTarget = 'file',
): Promise<Json> {
  let path: string
  if (target === 'directory') {
    const root = resolveFolder(core, id)
    try {
      path = name
        ? attachmentPath(core, id, name)
        : root
    }
    catch {
      return { error: '文件夹路径非法' }
    }
    try {
      let current = root
      const rootStat = lstatSync(current)
      if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) {
        return { error: '附件文件夹不存在或不是普通文件夹' }
      }
      for (const part of name
        ? name.split('/')
        : []) {
        current = join(current, part)
        const stat = lstatSync(current)
        if (!stat.isDirectory() || stat.isSymbolicLink()) {
          return { error: '附件文件夹不存在或不是普通文件夹' }
        }
      }
    }
    catch {
      return { error: '附件文件夹不存在或不是普通文件夹' }
    }
    const error = await shell.openPath(path)
    if (error)
      return { error }
    return { ok: true }
  }
  try {
    path = attachmentPath(core, id, name)
  }
  catch {
    return { error: '文件名非法' }
  }
  if (!existsSync(path))
    return { error: '附件不存在' }
  shell.showItemInFolder(path)
  return { ok: true }
}

/**
 * @description 用新下载的 PDF 替换同名附件行：删旧行与插新行在同一事务内，新行沿用旧行主附件标记。
 * @param core 存储上下文。
 * @param itemId 论文 id。
 * @param fileName 附件相对路径。
 * @remarks 文件已由下载侧落到正式路径；替换失败时旧行原样保留。
 */
export function replacePdf(core: Core, itemId: string, fileName: string): void {
  const prev = getAttachmentByItem(core.handle, itemId, fileName)
  const prevWasMain = prev?.isMain === true
  core.handle.raw.transaction(() => {
    if (prev)
      deleteAttachmentRow(core.handle, prev.id)
    insertAttachment(core.handle, itemId, 'pdf', fileName, prevWasMain
      ? { isMain: true }
      : undefined)
  })()
  if (prev)
    attLog.info(`同名 PDF 覆盖完成: paper=${itemId} attachment=${prev.id} count=1`)
}

/**
 * @description 双向核对 attachments 行与附件夹文件，把上次会话残留的不一致收敛到不变量上。
 * 保留内容已裁决为缺失的附件行，清理其余无文件的附件行及依赖行，并为孤儿文件补行。
 * 无 paper 行的附件目录仅记录日志。
 * @param core 当前文库数据库上下文。
 * @param intentionallyMissing 内容已裁决为缺失的登记附件标识。
 * @returns 仍存在登记行且内容缺失的裁决附件标识。
 * @remarks 须在任何 renderer 查询前调用；幂等，重复执行无副作用。启动修复期间阅读窗尚未打开，
 * 不会命中被锁定的文件。
 */
export function repairAttachments(core: Core, intentionallyMissing: Set<string>): Set<string> {
  const root = attachmentsRoot(core.dataDir)
  const rows = allAttachments(core.handle)
  const known = new Set(rows.map(r => `${r.item_id}\n${r.file_name}`))
  const stillMissing = new Set<string>()
  for (const r of rows) {
    let present = false
    try {
      present = existsSync(attachmentPath(core, r.item_id, r.file_name))
    }
    catch {
      present = false
    }
    if (present)
      continue
    if (intentionallyMissing.has(r.id)) {
      stillMissing.add(r.id)
      continue
    }
    // 读取侧按不可信输入处理：单行清理失败记日志跳过，不让修复中断启动
    try {
      deleteAttachmentRow(core.handle, r.id)
      attLog.warn(`启动修复：附件行无对应文件，已删行: item=${r.item_id} file=${r.file_name}`)
    }
    catch (e) {
      attLog.error(`启动修复：死行清理失败（保留待下次）: item=${r.item_id} file=${r.file_name}: ${String((e as Error)?.message ?? e)}`)
    }
  }
  let folders: string[]
  try {
    folders = readdirSync(root)
  }
  catch {
    return stillMissing // 附件根目录不存在时仍保留缺失附件标识。
  }
  for (const entry of folders) {
    if (entry.startsWith('.'))
      continue
    const dir = join(root, entry)
    if (!paperExists(core.handle, entry)) {
      attLog.warn(`启动修复：附件夹无对应论文行（不自动清理）: ${dir}`)
      continue
    }
    const orphans = scanAttachmentFiles(dir)
      .filter(({ fileName }) => !known.has(`${entry}\n${fileName}`))
      // 按修改时间升序采纳，保证最早文件先落库并被自动设为主
      .sort((a, b) => a.mtime - b.mtime || a.fileName.localeCompare(b.fileName))
    for (const { fileName } of orphans) {
      const ext = extname(fileName).slice(1).toLowerCase()
      try {
        attachmentPath(core, entry, fileName)
        insertAttachment(core.handle, entry, ext, fileName)
        known.add(`${entry}\n${fileName}`)
        attLog.info(`启动修复：采纳无行文件为附件: item=${entry} file=${fileName}`)
      }
      catch (e) {
        attLog.warn(`启动修复：孤儿文件采纳失败（保持无行状态）: item=${entry} file=${fileName}: ${String((e as Error)?.message ?? e)}`)
      }
    }
  }
  return stillMissing
}

/**
 * @description 切换论文主附件，新主为 PDF 时补提取任务。
 * @param deps 附件业务依赖。
 * @param id 论文 id。
 * @param attachmentId 目标附件 id。
 * @returns 切换后的附件清单。
 * @remarks 其它 PDF 的既有提取产物保留。
 */
export function setMainAttachment(deps: AttachmentDeps, id: string, attachmentId: string): Json {
  switchMainAttachment(deps.core.handle, id, attachmentId)
  const next = getAttachment(deps.core.handle, attachmentId)
  if (next?.ext === 'pdf')
    deps.hooks.onAttachmentsChanged(id)
  deps.emit('server-changed', null) // 附件主标记刷新
  return listAttachments(deps.core, id)
}
