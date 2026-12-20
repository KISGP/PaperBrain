/**
 * @description 附件文件与表行同步：入库复制、清单扫描、改名/移动/删除、文本附件读写、启动修复，
 * 以及跨域副作用编排。
 * 不变量：DB 事务是唯一提交点，磁盘动作围绕提交点先暂存、后生效——任何失败只落在
 * 孤儿文件方向（文件多于行），残留由启动修复收敛；禁止产生「行在文件无」的死行。
 */

import { randomUUID } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { mkdtemp, readdir, stat } from 'node:fs/promises'
import { basename, dirname, extname, isAbsolute, join, relative, sep } from 'node:path'
import { Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { purgeCover } from '@main/domains/attachments/coverCache'
import { inspectAttachmentPath } from '@main/domains/attachments/fileState'
import { collectDocumentImageReferences, collectPastedImageReferences, isImageReferenceDocument, rebaseDocumentImageReferences, resolveSourcePastedImageReference, rewriteDocumentImageReferences } from '@main/domains/attachments/markdownImageRefs'
import { createNamedAttachment } from '@main/domains/attachments/naming'
import { allAttachments, attachmentsByFileName, defaultPdfAttachment, deleteAttachmentFolderRows, deleteAttachmentRow, getAttachment, getAttachmentByItem, getMainAttachment, insertAttachment, listAttachmentRows, paperExists, renameAttachmentFolderRows, renameAttachmentRow, switchMainAttachment } from '@main/domains/attachments/repos'
import { type AttachmentDeps } from '@main/domains/attachments/types'
import { forEachConcurrent } from '@main/infra/concurrent'
import { type Core, type Emitter, isUnsafePathPart } from '@main/infra/core'
import { type Json } from '@main/infra/db/client'
import { isStorageFrozen } from '@main/infra/freeze'
import { attachmentPath, attachmentsRoot, resolveFolder } from '@main/infra/paths'
import { type AttachCopyProgress } from '@shared/events'
import { isNoteAttachment, isTextAttachment, JSON_CANVAS_EXT, type TextAttachmentKind } from '@shared/lib/attachmentKinds'
import { coverVersion } from '@shared/lib/coverVersion'
import { buildPastedImageAttachmentPath, isPastedImageAttachmentPath, isPastedImageFileName, MAX_PASTED_IMAGE_BYTES, PASTED_IMAGE_FOLDER, pastedImageExtension, pastedImageMimeType, relativePastedImagePath } from '@shared/lib/markdownImages'
import { hasReservedFileChar, sanitizeId } from '@shared/lib/sanitize'
import { type AttachmentCopyResult, type AttachmentRevealTarget, type AttachmentSource, type TextWriteResult } from '@shared/types'
import { shell } from 'electron'
import log from 'electron-log/main'
import { type Dirent, existsSync, lstatSync, mkdirSync, readdirSync, readFile, readFileSync, realpathSync, remove, renameSync, rmSync, statSync, writeFileSync } from 'fs-extra'

export type { AttachmentDeps } from '@main/domains/attachments/types'

const attLog = log.scope('attachments')

/**
 * @description 列出论文中支持引用粘贴图片的已登记文档。
 * @param core 存储上下文。
 * @param id 论文 id。
 * @returns 文档的附件相对路径。
 */
function listImageReferenceDocuments(core: Core, id: string): string[] {
  return (listAttachmentRows(core.handle, id) as Array<{ fileName: string }>)
    .map(row => row.fileName)
    .filter(isImageReferenceDocument)
}

/**
 * @description 逐文档读取已保存的粘贴图片引用，读取或解析失败时向调用方抛出异常。
 * @param core 存储上下文。
 * @param id 论文 id。
 * @param documentNames 待扫描的文档附件相对路径。
 * @returns 按文档顺序产出的图片附件相对路径，不同文档间可重复。
 */
export function* iteratePastedImageReferences(
  core: Core,
  id: string,
  documentNames: readonly string[],
): Generator<string> {
  for (const name of documentNames)
    yield* collectPastedImageReferences(readText(core, id, name), name)
}

/**
 * @description 判断已保存的文档是否引用指定图片，命中后停止读取后续文档。
 * @param core 存储上下文。
 * @param id 论文 id。
 * @param imageName 图片附件相对路径。
 * @param documentNames 已检查打开状态的文档列表，未提供时查询当前已登记文档。
 * @returns 是否存在引用。
 */
function isPastedImageReferenced(
  core: Core,
  id: string,
  imageName: string,
  documentNames = listImageReferenceDocuments(core, id),
): boolean {
  for (const name of iteratePastedImageReferences(core, id, documentNames)) {
    if (name === imageName)
      return true
  }
  return false
}

/**
 * @description 丢弃未随文档发布的导入图片。
 * @param core 存储上下文。
 * @param id 论文 id。
 * @param fileNames 本次导入新建的图片附件相对路径。
 * @remarks 仍被其他已发布文档引用时保留；行先删、文件后删，残留文件由启动修复收敛。
 */
function discardCreatedImages(core: Core, id: string, fileNames: string[]): void {
  for (const fileName of new Set(fileNames)) {
    try {
      if (isPastedImageReferenced(core, id, fileName))
        continue
      const row = getAttachmentByItem(core.handle, id, fileName)
      if (row)
        deleteAttachmentRow(core.handle, row.id)
      rmSync(attachmentPath(core, id, fileName), { force: true })
      attLog.info(`导入未发布文档的图片已回收: item=${id} file=${fileName}`)
    }
    catch (error) {
      attLog.warn(`导入失败后的图片回收失败: item=${id} file=${fileName}: ${String((error as Error)?.message ?? error)}`)
    }
  }
}

/**
 * @description 附件行补文件字节数和修改时间，文件不可用时保留登记信息。
 */
function entryWithSize(core: Core, id: string, e: Json): Json {
  try {
    const { size, mtimeMs } = statSync(attachmentPath(core, id, String(e.fileName)))
    return { ...e, size, mtimeMs }
  }
  catch {
    return e
  }
}

/**
 * @description 仅排除已确认缺失的附件，存储暂不可用时保留登记信息。
 */
function isMissingAttachment(core: Core, id: string, row: Json): boolean {
  try {
    return inspectAttachmentPath(attachmentsRoot(core.dataDir), attachmentPath(core, id, String(row.fileName))).kind === 'missing'
  }
  catch (error) {
    attLog.warn(`附件路径无效: item=${id} file=${String(row.fileName)}`, error)
    return false
  }
}

/**
 * @description 查找磁盘上可用的 PDF，优先保留原有主附件选择。
 */
function availablePdf(core: Core, id: string): Json | null {
  const preferred = defaultPdfAttachment(core.handle, id)
  if (!preferred || !isMissingAttachment(core, id, preferred))
    return preferred
  return listAttachmentRows(core.handle, id)
    .find(row => String(row.ext).toLowerCase() === 'pdf' && !isMissingAttachment(core, id, row)) ?? null
}

/**
 * @description 双击优先读取已登记的主附件或最早 PDF，无可打开记录时再发现外部新增文件。
 */
export function defaultFile(core: Core, id: string): Json | null {
  const main = getMainAttachment(core.handle, id)
  const existing = main && !isMissingAttachment(core, id, main)
    ? main
    : availablePdf(core, id)
  if (existing || !paperExists(core.handle, id))
    return existing
  discoverUnregisteredAttachments(core, id, resolveFolder(core, id))
  const discoveredMain = getMainAttachment(core.handle, id)
  return discoveredMain && !isMissingAttachment(core, id, discoveredMain)
    ? discoveredMain
    : availablePdf(core, id)
}

/**
 * @description 仅读取已登记的默认 PDF 信息，网格浏览时避免扫描和登记目录文件。
 * @param core 存储上下文。
 * @param id 论文标识。
 * @returns 主 PDF 或最早登记的 PDF，无 PDF 时返回 null。
 */
export function coverPdf(core: Core, id: string): (Json & { id: string }) | null {
  const pdf = availablePdf(core, id)
  return pdf
    ? {
        ...entryWithSize(core, id, pdf),
        id: String(pdf.id),
      }
    : null
}

/**
 * @description 该论文附件列表：附件根目录、可见子目录与磁盘上存在的登记行。
 * @remarks `.assets` 内的粘贴图片属于文档内部资源，不出现在通用附件清单中；其清理经 `find_unreferenced_pasted_images` 单独入口。
 */
export function listAttachments(core: Core, id: string): Json {
  const folder = resolveFolder(core, id)
  discoverUnregisteredAttachments(core, id, folder)
  const files = (listAttachmentRows(core.handle, id))
    .filter(row => !isPastedImageAttachmentPath(String(row.fileName)))
    .flatMap((row) => {
      try {
        const state = inspectAttachmentPath(attachmentsRoot(core.dataDir), attachmentPath(core, id, String(row.fileName)))
        if (state.kind === 'file') {
          const entry = {
            ...row,
            size: state.stat.size,
            mtimeMs: state.stat.mtimeMs,
          }
          return [entry]
        }
        if (state.kind === 'unavailable') {
          attLog.warn(`附件状态读取失败，保留列表记录: item=${id} file=${String(row.fileName)}`, state.error)
          return [row]
        }
        // 外部删除可能是误操作，保留登记和关联数据供文件恢复后使用。
        return []
      }
      catch (error) {
        attLog.warn(`附件路径无效，跳过列表记录: item=${id} file=${String(row.fileName)}`, error)
        return []
      }
    })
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
  return existingAttachmentPath(core, id, fileName)
}

/**
 * @description 校验已登记附件及其磁盘路径，拒绝符号链接与越界路径。
 */
function existingAttachmentPath(core: Core, id: string, fileName: string): string {
  if (!getAttachmentByItem(core.handle, id, fileName))
    throw new Error('附件不存在或尚未登记')

  const path = attachmentPath(core, id, fileName)
  let current = resolveFolder(core, id)
  const itemStat = lstatSync(current)
  if (!itemStat.isDirectory() || itemStat.isSymbolicLink())
    throw new Error('附件目录无效')

  const parts = fileName.split('/')
  for (const part of parts.slice(0, -1)) {
    current = join(current, part)
    const directoryStat = lstatSync(current)
    if (!directoryStat.isDirectory() || directoryStat.isSymbolicLink())
      throw new Error('附件目录无效')
  }

  const fileStat = lstatSync(path)
  if (!fileStat.isFile() || fileStat.isSymbolicLink())
    throw new Error('附件文件无效')

  const root = realpathSync(attachmentsRoot(core.dataDir))
  const resolvedPath = realpathSync(path)
  const rootRelativePath = relative(root, resolvedPath)
  if (rootRelativePath === '..' || rootRelativePath.startsWith(`..${sep}`) || isAbsolute(rootRelativePath))
    throw new Error('附件路径越界')
  return resolvedPath
}

/**
 * @description 查找论文当前可读取的 PDF，优先选择主附件。
 * @param core 存储上下文。
 * @param id 论文标识。
 * @returns 没有可用 PDF 时返回 null。
 */
export function readablePaperPdf(core: Core, id: string): string | null {
  const files = listAttachmentRows(core.handle, id)
    .filter(row => typeof row.ext === 'string' && row.ext.toLowerCase() === 'pdf' && typeof row.fileName === 'string')
    .sort((a, b) => Number(b.isMain) - Number(a.isMain))
  for (const file of files) {
    const name = String(file.fileName)
    try {
      existingAttachmentPath(core, id, name)
      return name
    }
    catch (error) {
      attLog.warn(`论文 PDF 附件不可用：item=${id} file=${name}`, error)
    }
  }
  return null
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

/**
 * @description 导入 Markdown 文档引用的源图片及目标附件路径。
 */
interface ImportedPastedImage {
  fileName: string
  error?: string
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
 * @description 创建并验证论文 `.assets` 目录。
 * @param core 存储上下文。
 * @param id 论文 id。
 * @returns 普通目录的绝对路径。
 * @remarks 论文目录与 `.assets` 均拒绝符号链接。
 */
function ensurePastedImageAssetsFolder(core: Core, id: string): string {
  const folder = resolveFolder(core, id)
  mkdirSync(folder, { recursive: true })
  const folderStat = lstatSync(folder)
  if (!folderStat.isDirectory() || folderStat.isSymbolicLink())
    throw new Error('图片附件目录无效')

  const assetsFolder = attachmentPath(core, id, PASTED_IMAGE_FOLDER)
  if (!existsSync(assetsFolder))
    mkdirSync(assetsFolder)
  const assetsStat = lstatSync(assetsFolder)
  if (!assetsStat.isDirectory() || assetsStat.isSymbolicLink())
    throw new Error('图片资源目录无效')
  return assetsFolder
}

/**
 * @description 原子发布附件文件：写隐藏临时文件、改名为目标并登记附件行。
 * @param core 存储上下文。
 * @param id 论文 id。
 * @param temporaryName 附件目录内的隐藏临时文件名。
 * @param fileName 目标附件相对路径。
 * @param extension 附件扩展名。
 * @param write 写入临时文件的动作。
 * @returns 发布完成。
 * @remarks 写入、改名或登记失败都会清理临时文件；改名后登记失败还会删除已发布目标。
 */
async function publishAttachmentFile(
  core: Core,
  id: string,
  temporaryName: string,
  fileName: string,
  extension: string,
  write: (temporaryPath: string) => void | Promise<void>,
): Promise<void> {
  const target = attachmentPath(core, id, fileName)
  const temporary = attachmentPath(core, id, temporaryName)
  let renamed = false
  try {
    await write(temporary)
    renameSync(temporary, target)
    renamed = true
    insertAttachment(core.handle, id, extension, fileName)
  }
  catch (error) {
    try {
      rmSync(temporary, { force: true })
      if (renamed)
        rmSync(target, { force: true })
    }
    catch (cleanupError) {
      attLog.warn(`附件发布失败后的残留清理失败：${fileName}：${String((cleanupError as Error)?.message ?? cleanupError)}`)
    }
    throw error
  }
}

/**
 * @description 创建透传复制流，立即报告零进度，之后每隔至少 200 毫秒报告累计字节数。
 * @param progress 当前文件的进度事件固定字段。
 * @param emit 附件事件发射器。
 * @returns 计量流和实时累计字节数。
 */
function createAttachmentCopyMeter(
  progress: Omit<AttachCopyProgress, 'received'>,
  emit: Emitter,
): { stream: Transform, readonly received: number } {
  let received = 0
  let lastEmit = performance.now()
  const report = (): void => {
    emit('attach-copy-progress', { ...progress, received })
  }
  const stream = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      received += chunk.length
      const now = performance.now()
      if (now - lastEmit >= 200) {
        lastEmit = now
        report()
      }
      callback(null, chunk)
    },
  })
  report()
  return {
    stream,
    get received() {
      return received
    },
  }
}

/**
 * @description 将导入文档引用的源图片复制到目标论文 `.assets` 并登记。
 * @param core 存储上下文。
 * @param id 论文 id。
 * @param sourcePath 源 `.assets` 图片绝对路径。
 * @param signal 当前附件复制批次的取消信号。
 * @param batchId 附件复制批次标识。
 * @param emit 附件复制进度事件发射器。
 * @returns 目标附件相对路径和已复制字节数。
 * @remarks 使用新 UUID 命名；写入、发布或登记失败会移除未提交文件。
 */
async function copyImportedPastedImage(
  core: Core,
  id: string,
  sourcePath: string,
  signal: AbortSignal,
  batchId: string | undefined,
  emit: Emitter,
): Promise<{ fileName: string, size: number }> {
  const sourceFolder = dirname(sourcePath)
  const sourceFolderStat = lstatSync(sourceFolder)
  if (basename(sourceFolder) !== PASTED_IMAGE_FOLDER || !sourceFolderStat.isDirectory() || sourceFolderStat.isSymbolicLink())
    throw new Error('源图片资源目录无效')
  const sourceStat = lstatSync(sourcePath)
  const extension = extname(sourcePath).slice(1).toLowerCase()
  if (!sourceStat.isFile() || sourceStat.isSymbolicLink() || !isPastedImageFileName(basename(sourcePath)))
    throw new Error('源图片不存在或不可读取')

  const fileName = buildPastedImageAttachmentPath(randomUUID(), extension)
  const temporaryName = `${PASTED_IMAGE_FOLDER}/.paperbrain-image-import-${randomUUID()}.tmp`
  ensurePastedImageAssetsFolder(core, id)
  const total = sourceStat.size
  const meter = createAttachmentCopyMeter({ itemId: id, batchId, fileName, total }, emit)
  await publishAttachmentFile(core, id, temporaryName, fileName, extension, async (temporary) => {
    await pipeline(
      createReadStream(sourcePath),
      meter.stream,
      createWriteStream(temporary, { flags: 'wx' }),
      { signal },
    )
    if (signal.aborted || isStorageFrozen())
      throw new Error('附件复制已取消或存储正在迁移')
  })
  emit('attach-copy-done', {
    itemId: id,
    batchId,
    fileName,
    size: meter.received,
  })
  return { fileName, size: meter.received }
}

/**
 * @description 导入笔记或白板时复制其实际引用的 `.assets` 图片并重写目标引用。
 * @param core 存储上下文。
 * @param id 论文 id。
 * @param sourcePath 导入文档的源磁盘路径。
 * @param targetName 文档在论文附件目录中的首选目标路径。
 * @param content 当前复制批次中的文档内容。
 * @param signal 当前附件复制批次的取消信号。
 * @param batchId 附件复制批次标识。
 * @param emit 附件复制进度事件发射器。
 * @param copiedImages 当前批次已处理的源图片路径映射。
 * @param createdImages 本次导入新建的图片附件相对路径（文档未发布时用于回收）。
 * @param reportFailure 记录图片依赖缺失或无法导入的回调。
 * @returns 带有目标图片相对路径的文档内容。
 * @remarks 缺失图片保持原文件名并记录批次失败，不会阻止文档导入。
 */
async function rewriteImportedDocumentImageReferences(
  core: Core,
  id: string,
  sourcePath: string,
  targetName: string,
  content: string,
  signal: AbortSignal,
  batchId: string | undefined,
  emit: Emitter,
  copiedImages: Map<string, ImportedPastedImage>,
  createdImages: string[],
  reportFailure: (fileName: string, error: string) => void,
): Promise<string> {
  const references = collectDocumentImageReferences(content, sourcePath)
  const targetByHref = new Map<string, string>()
  for (const href of new Set(references)) {
    const source = resolveSourcePastedImageReference(href, sourcePath)
    if (!source)
      continue
    let copied = copiedImages.get(source.sourcePath)
    if (!copied) {
      try {
        copied = await copyImportedPastedImage(core, id, source.sourcePath, signal, batchId, emit)
        createdImages.push(copied.fileName)
      }
      catch (error) {
        if (signal.aborted || isStorageFrozen())
          throw error
        copied = {
          fileName: source.attachmentPath,
          error: '源图片不存在或无法导入',
        }
        attLog.warn(`导入粘贴图片失败：item=${id} source=${source.sourcePath}: ${String((error as Error)?.message ?? error)}`)
      }
      copiedImages.set(source.sourcePath, copied)
    }
    if (copied.error)
      reportFailure(`${targetName} → ${source.attachmentPath}`, copied.error)
    targetByHref.set(href, copied.fileName)
  }

  return rewriteDocumentImageReferences(content, sourcePath, (href) => {
    const fileName = targetByHref.get(href)
    return fileName
      ? relativePastedImagePath(targetName, fileName)
      : null
  })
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
): AttachmentCopyResult {
  if (!paperExists(core.handle, id))
    throw new Error('论文不存在')
  const folder = resolveFolder(core, id)
  mkdirSync(folder, { recursive: true })
  const skipped: Array<{ path: string, reason: string }> = []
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
    const copiedImages = new Map<string, ImportedPastedImage>()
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
      let documentPublished = false
      const createdImages: string[] = []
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
        const meter = createAttachmentCopyMeter({ itemId: id, batchId, fileName, total }, emit)
        await pipeline(createReadStream(src), meter.stream, createWriteStream(temporaryPath), {
          signal: controller.signal,
        })
        if (batch?.cancelRequested)
          continue

        // 重名只改变末级文件名，图片相对路径可在最终发布前计算。
        if (isImageReferenceDocument(sourceName)) {
          const copiedContent = readFileSync(temporaryPath, 'utf8')
          try {
            const rewrittenContent = await rewriteImportedDocumentImageReferences(
              core,
              id,
              src,
              fileName,
              copiedContent,
              controller.signal,
              batchId,
              emit,
              copiedImages,
              createdImages,
              (missingFile, reason) => {
                batch?.failures.push({ fileName: missingFile, error: reason })
                emit('attach-copy-failed', {
                  itemId: id,
                  batchId,
                  fileName: missingFile,
                  error: reason,
                })
              },
            )
            if (rewrittenContent !== copiedContent)
              writeFileSync(temporaryPath, rewrittenContent, 'utf8')
          }
          catch (error) {
            if (batch?.cancelRequested || isStorageFrozen())
              throw error
            const reason = '文档图片引用无法解析，已保留原文导入'
            batch?.failures.push({ fileName, error: reason })
            attLog.warn(`导入文档图片引用解析失败：item=${id} file=${fileName}: ${String((error as Error)?.message ?? error)}`)
            emit('attach-copy-failed', {
              itemId: id,
              batchId,
              fileName,
              error: reason,
            })
          }
        }
        if (batch?.cancelRequested) {
          discardCreatedImages(core, id, createdImages)
          continue
        }
        fileName = createNamedAttachment(core, id, fileName, { temporary: temporaryPath })
        documentPublished = true
        emit('attach-copy-done', {
          itemId: id,
          batchId,
          fileName,
          size: meter.received,
        })
      }
      catch (e) {
        const reason = String((e as Error)?.message ?? e)
        if (!documentPublished)
          discardCreatedImages(core, id, createdImages)
        if (batch?.cancelRequested)
          continue
        batch?.failures.push({ fileName, error: reason })
        attLog.warn(`附件复制失败：item=${id} file=${fileName}：${reason}`)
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

/**
 * @description 将剪贴板栅格图片保存并登记为论文附件。
 * @param core 存储上下文。
 * @param id 论文 id。
 * @param mimeType 剪贴板图片 MIME 类型。
 * @param data 图片字节。
 * @returns `.assets` 内的附件相对路径。
 * @remarks 图片先写入隐藏临时文件，再原子发布并登记；任一步失败都会清理未提交文件。
 */
export async function savePastedImage(
  core: Core,
  id: string,
  mimeType: string,
  data: Uint8Array,
): Promise<{ fileName: string }> {
  if (!paperExists(core.handle, id))
    throw new Error('论文不存在')
  const extension = pastedImageExtension(mimeType)
  if (!extension || data.byteLength === 0)
    throw new TypeError('图片格式或内容无效')
  if (data.byteLength > MAX_PASTED_IMAGE_BYTES)
    throw new TypeError('图片超过允许的大小')

  ensurePastedImageAssetsFolder(core, id)
  const fileName = buildPastedImageAttachmentPath(randomUUID(), extension)
  const temporaryName = `${PASTED_IMAGE_FOLDER}/.paperbrain-image-${randomUUID()}.tmp`
  await publishAttachmentFile(core, id, temporaryName, fileName, extension, (temporary) => {
    writeFileSync(temporary, data, { flag: 'wx' })
  })
  return { fileName }
}

/**
 * @description 解析已登记的粘贴图片附件，供 pbimg 协议读取。
 * @param core 存储上下文。
 * @param id 论文 id。
 * @param fileName `.assets` 内的图片附件相对路径。
 * @returns 图片绝对路径与 MIME 类型。
 * @remarks 只允许登记的 `.assets` 粘贴栅格图片，且拒绝符号链接与非普通文件。
 */
export function resolvePastedImage(
  core: Core,
  id: string,
  fileName: string,
): { path: string, mimeType: string } {
  if (!isPastedImageAttachmentPath(fileName) || !getAttachmentByItem(core.handle, id, fileName))
    throw new Error('图片附件不存在')
  const folder = resolveFolder(core, id)
  const folderStat = lstatSync(folder)
  if (!folderStat.isDirectory() || folderStat.isSymbolicLink())
    throw new Error('图片附件目录无效')
  const assetsStat = lstatSync(attachmentPath(core, id, PASTED_IMAGE_FOLDER))
  if (!assetsStat.isDirectory() || assetsStat.isSymbolicLink())
    throw new Error('图片资源目录无效')
  const path = attachmentPath(core, id, fileName)
  const fileStat = lstatSync(path)
  if (!fileStat.isFile() || fileStat.isSymbolicLink())
    throw new Error('图片附件无效')
  const mimeType = pastedImageMimeType(extname(fileName).slice(1))
  if (!mimeType)
    throw new Error('图片附件格式无效')
  return { path, mimeType }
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
 * @param expectedContent Markdown 编辑器最近读取或保存的文件内容。
 * @returns 写入成功标志；Markdown 磁盘内容已变化时返回最新内容且不写入。
 * @remarks 须已登记为附件，防止写入未纳管路径；版本比较与写入在同一主进程调用中同步完成。
 */
export function writeText(
  core: Core,
  id: string,
  name: string,
  content: string,
  expectedContent?: string,
): TextWriteResult {
  if (!isTextAttachment(name))
    throw new Error('仅支持笔记、画布和白板附件')
  if (expectedContent !== undefined && !isNoteAttachment(name))
    throw new TypeError('版本检查仅支持 Markdown 笔记')
  const path = attachmentPath(core, id, name)
  const row = getAttachmentByItem(core.handle, id, name)
  if (!row)
    throw new Error('附件不存在')
  if (expectedContent !== undefined) {
    // 磁盘文件被外部删除时按「无内容」比较，允许编辑器重新落盘而不是永久失败。
    const latestContent = existsSync(path)
      ? readFileSync(path, 'utf8')
      : expectedContent
    if (latestContent !== expectedContent)
      return { ok: false, stale: true, latestContent }
  }
  writeFileSync(path, content, 'utf8')
  return { ok: true }
}

/**
 * @description 单篇文档因附件路径深度变化而需更新的图片引用内容。
 */
interface DocumentImagePathChange {
  oldName: string
  newName: string
  oldContent: string
  newContent: string
}

/**
 * @description 预先计算一组笔记或白板的目标 `.assets` 相对引用。
 * @param core 存储上下文。
 * @param id 论文 id。
 * @param pathChanges 文档当前路径与目标路径。
 * @returns 内容确实需要改写的文档清单。
 */
function prepareDocumentImagePathChanges(
  core: Core,
  id: string,
  pathChanges: Array<{ oldName: string, newName: string }>,
): DocumentImagePathChange[] {
  const changes: DocumentImagePathChange[] = []
  for (const { oldName, newName } of pathChanges) {
    if (!isImageReferenceDocument(oldName))
      continue
    const oldContent = readFileSync(attachmentPath(core, id, oldName), 'utf8')
    const newContent = rebaseDocumentImageReferences(oldContent, oldName, newName)
    if (newContent !== oldContent) {
      changes.push({
        oldName,
        newName,
        oldContent,
        newContent,
      })
    }
  }
  return changes
}

/**
 * @description 写入已移动文档的新图片引用。
 * @param core 存储上下文。
 * @param id 论文 id。
 * @param changes 待写入的文档内容变更。
 */
function applyDocumentImagePathChanges(
  core: Core,
  id: string,
  changes: DocumentImagePathChange[],
): void {
  for (const change of changes)
    writeFileSync(attachmentPath(core, id, change.newName), change.newContent, 'utf8')
}

/**
 * @description 在附件路径回滚后恢复文档原始内容。
 * @param core 存储上下文。
 * @param id 论文 id。
 * @param changes 已计算的文档内容变更。
 * @returns 恢复失败的文档名清单；为空表示全部恢复。
 */
function restoreDocumentImagePathChanges(
  core: Core,
  id: string,
  changes: DocumentImagePathChange[],
): string[] {
  const failures: string[] = []
  for (const change of changes) {
    try {
      writeFileSync(attachmentPath(core, id, change.oldName), change.oldContent, 'utf8')
    }
    catch (error) {
      failures.push(change.oldName)
      attLog.error(`附件移动回滚时恢复文档失败：item=${id} file=${change.oldName}: ${String((error as Error)?.message ?? error)}`)
    }
  }
  return failures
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

const TEXT_ATTACHMENT_TEMPLATES = {
  note: { name: '笔记.md', text: '' },
  canvas: { name: DEFAULT_CANVAS_NAME, text: EMPTY_SCENE },
  whiteboard: {
    name: `白板.${JSON_CANVAS_EXT}`,
    text: `${JSON.stringify({ nodes: [], edges: [] }, null, 2)}\n`,
  },
} satisfies Record<TextAttachmentKind, { name: string, text: string }>

/**
 * @description 按模板创建并登记文本附件。
 * @param core 存储上下文。
 * @param id 论文 ID。
 * @param kind 文本附件类型。
 * @returns 去重后的文件名。
 */
export function createTextAttachment(core: Core, id: string, kind: TextAttachmentKind): string {
  if (!paperExists(core.handle, id))
    throw new Error('论文不存在')
  mkdirSync(resolveFolder(core, id), { recursive: true })
  const { name, text } = TEXT_ATTACHMENT_TEMPLATES[kind]
  return createNamedAttachment(core, id, name, { text })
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
  let imageChanges: DocumentImagePathChange[]
  try {
    imageChanges = prepareDocumentImagePathChanges(core, id, [
      { oldName, newName: nextName },
    ])
  }
  catch (error) {
    const message = String((error as Error)?.message ?? error)
    attLog.warn(`移动附件前重写图片引用失败：item=${id} file=${oldName}: ${message}`)
    return { error: `无法更新图片引用：${message}` }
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
    applyDocumentImagePathChanges(core, id, imageChanges)
  }
  catch (e) {
    try {
      renameAttachmentRow(core.handle, row.id, oldName)
    }
    catch (rollbackError) {
      attLog.error(`附件移动失败且登记路径回滚失败: ${destination} -> ${source}: ${String((rollbackError as Error)?.message ?? rollbackError)}`)
    }
    let fileRollbackError = ''
    try {
      renameSync(destination, source)
    }
    catch (rollbackError) {
      fileRollbackError = String((rollbackError as Error)?.message ?? rollbackError)
      attLog.error(`附件移动数据库失败且文件回滚失败: ${source} -> ${destination}: ${fileRollbackError}`)
    }
    const restoreFailures = restoreDocumentImagePathChanges(core, id, imageChanges)
    const restoreNote = restoreFailures.length
      ? `；以下文档的图片引用未能回滚，请手动检查：${restoreFailures.join('、')}`
      : ''
    const message = String((e as Error)?.message ?? e)
    return {
      error: fileRollbackError
        ? `附件记录更新失败，且文件回滚失败：${fileRollbackError}${restoreNote}`
        : `${message}${restoreNote}`,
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

  const documentPaths = rows
    .filter(row => row.fileName.startsWith(sourcePrefix))
    .map((row) => {
      const oldName = row.fileName
      return {
        oldName,
        newName: `${nextFolder}${oldName.slice(folderName.length)}`,
      }
    })
  let imageChanges: DocumentImagePathChange[]
  try {
    imageChanges = prepareDocumentImagePathChanges(core, id, documentPaths)
  }
  catch (error) {
    const message = String((error as Error)?.message ?? error)
    attLog.warn(`移动附件文件夹前重写图片引用失败：item=${id} folder=${folderName}: ${message}`)
    return { error: `无法更新文件夹内的图片引用：${message}` }
  }

  try {
    renameSync(source, destination)
  }
  catch (e) {
    return {
      error: String((e as Error)?.message ?? e),
    }
  }
  let rowsRenamed = false
  try {
    renameAttachmentFolderRows(core.handle, id, folderName, nextFolder)
    rowsRenamed = true
    applyDocumentImagePathChanges(core, id, imageChanges)
  }
  catch (e) {
    if (rowsRenamed) {
      try {
        renameAttachmentFolderRows(core.handle, id, nextFolder, folderName)
      }
      catch (rollbackError) {
        attLog.error(`移动附件文件夹失败且记录路径回滚失败: ${destination} -> ${source}: ${String((rollbackError as Error)?.message ?? rollbackError)}`)
      }
    }
    let dirRollbackError = ''
    try {
      renameSync(destination, source)
    }
    catch (rollbackError) {
      dirRollbackError = String((rollbackError as Error)?.message ?? rollbackError)
      attLog.error(`子文件夹移动后记录更新失败且目录回滚失败: ${source} -> ${destination}: ${dirRollbackError}`)
    }
    const restoreFailures = restoreDocumentImagePathChanges(core, id, imageChanges)
    const restoreNote = restoreFailures.length
      ? `；以下文档的图片引用未能回滚，请手动检查：${restoreFailures.join('、')}`
      : ''
    const message = String((e as Error)?.message ?? e)
    return {
      error: dirRollbackError
        ? `附件记录更新失败，且目录回滚失败：${dirRollbackError}${restoreNote}`
        : `${message}${restoreNote}`,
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
  const remainingPdf = coverPdf(deps.core, id)
  purgeCover(id, remainingPdf
    ? coverVersion(remainingPdf)
    : undefined)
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
  }
  catch {
    return { error: '文件夹路径非法' }
  }
  const state = inspectAttachmentPath(attachmentsRoot(core.dataDir), path)
  if (state.kind === 'unavailable') {
    attLog.warn(`附件文件夹状态读取失败: item=${id} folder=${folderName}`, state.error)
    return { error: '无法访问附件文件夹' }
  }
  if (state.kind !== 'missing') {
    try {
      const attachmentRoot = realpathSync(attachmentsRoot(core.dataDir))
      const itemRoot = realpathSync(resolveFolder(core, id))
      const folderRealPath = realpathSync(path)
      const itemRelative = relative(attachmentRoot, itemRoot)
      const folderRelative = relative(itemRoot, folderRealPath)
      if (
        state.kind !== 'directory'
        || !itemRelative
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
    catch (error) {
      attLog.warn(`附件文件夹路径校验失败: item=${id} folder=${folderName}`, error)
      return { error: '无法访问附件文件夹' }
    }
  }

  const prefix = `${folderName}/`
  const descendants = (listAttachmentRows(core.handle, id) as Array<{ fileName: string }>).filter(
    row => row.fileName.startsWith(prefix),
  )
  try {
    // 缺失目录只清理登记，避免再次访问已不存在的磁盘路径。
    if (state.kind !== 'missing') {
      if (permanent)
        await remove(path)
      else
        await shell.trashItem(path)
    }
  }
  catch (e) {
    const message = String((e as Error)?.message ?? e)
    attLog.warn(`附件文件夹删除失败: ${path}: ${message}`)
    return { error: `${permanent ? '永久删除' : '移入系统回收站'}失败：${message}` }
  }

  try {
    deleteAttachmentFolderRows(core.handle, id, folderName)
    const main = getMainAttachment(core.handle, id)
    if (main && isMissingAttachment(core, id, main)) {
      const candidate = availablePdf(core, id)
      if (candidate)
        switchMainAttachment(core.handle, id, String(candidate.id))
    }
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
  if (isPastedImageAttachmentPath(name)) {
    const documents = listImageReferenceDocuments(deps.core, id)
    const openDocument = documents.find(fileName => deps.usage.isDocTabOpen(id, fileName))
    if (openDocument)
      return { error: `「${openDocument}」正在编辑，关闭后再清理图片` }
    try {
      if (isPastedImageReferenced(deps.core, id, name, documents))
        return { error: '图片仍被笔记或白板引用，无法删除' }
    }
    catch (error) {
      const message = String((error as Error)?.message ?? error)
      attLog.warn(`检查粘贴图片引用失败，已阻止删除: item=${id} file=${name}: ${message}`)
      return { error: `无法确认图片是否仍被引用：${message}` }
    }
  }
  const before = getAttachmentByItem(deps.core.handle, id, name) as { isMain?: boolean } | null
  const wasMain = before?.isMain === true
  const attachmentId = deps.hooks.cancelForFile(id, name)
  if (attachmentId)
    deps.trans.cancel(attachmentId)
  const result = await deleteFileEntry(deps.core, id, name, permanent)
  const ok = !result || !('error' in result)
  if (ok && name.toLowerCase().endsWith('.pdf')) {
    const remainingPdf = coverPdf(deps.core, id)
    purgeCover(id, remainingPdf
      ? coverVersion(remainingPdf)
      : undefined)
  }
  if (ok) {
    deps.emit('attachments-changed', {
      paperId: id,
      fileNames: [name],
    })
  }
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
  const state = inspectAttachmentPath(attachmentsRoot(core.dataDir), path)
  if (state.kind === 'unavailable') {
    attLog.warn(`附件状态读取失败: item=${id} file=${name}`, state.error)
    return { error: '无法访问附件文件' }
  }
  if (state.kind !== 'file' && state.kind !== 'missing')
    return { error: '目标不是有效的附件文件' }
  if (permanent && state.kind === 'file') {
    try {
      await remove(path)
    }
    catch (e) {
      return { error: `永久删除失败：${String((e as Error)?.message ?? e)}` }
    }
  }
  deleteAttachmentRow(core.handle, row.id)
  // 删除的是主附件时，把剩余最早 PDF 提升为主（无剩余 PDF 则进入无主态）
  if (row.isMain) {
    const candidate = availablePdf(core, id)
    if (candidate)
      switchMainAttachment(core.handle, id, String(candidate.id))
  }
  if (permanent || state.kind === 'missing') {
    attLog.info(`附件删除完成: item=${id} attachment=${row.id} count=1`)
    return { ok: true }
  }
  let purged = true
  return shell.trashItem(path)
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
export async function repairAttachments(core: Core, intentionallyMissing: Set<string>): Promise<Set<string>> {
  const root = attachmentsRoot(core.dataDir)
  const pending = new Map(allAttachments(core.handle).map(row => [`${row.item_id}\n${row.file_name}`, row]))
  const stillMissing = new Set<string>()
  if (!pending.size && !existsSync(root))
    return stillMissing
  const registered = new Set(Array.from(pending.values(), row => row.item_id))
  const folders = await readdir(root, { withFileTypes: true })
  const additions = new Map<string, Array<{ fileName: string, mtime: number }>>()
  const assets = new Map<string, Dirent[]>()
  // 目录项已能确认绝大部分登记文件存在，只有孤儿文件需要读取修改时间。
  await forEachConcurrent(folders, 8, async (folder) => {
    const id = folder.name
    if (id.startsWith('.') || !folder.isDirectory())
      return
    const dir = join(root, id)
    if (!registered.has(id) && !paperExists(core.handle, id)) {
      attLog.warn(`启动修复：附件夹无对应论文行（不自动清理）: ${dir}`)
      return
    }
    const visit = async (path: string, prefix: string): Promise<void> => {
      const entries = await readdir(path, { withFileTypes: true })
      for (const entry of entries) {
        if (!prefix && entry.name === PASTED_IMAGE_FOLDER && entry.isDirectory()) {
          const images = await readdir(join(path, entry.name), { withFileTypes: true }).catch((error: unknown) => {
            attLog.warn(`启动修复：图片资源目录读取失败: item=${id}`, error)
            return []
          })
          const unregistered = images.filter(image => image.isFile() && !pending.delete(`${id}\n${PASTED_IMAGE_FOLDER}/${image.name}`))
          if (unregistered.length)
            assets.set(id, unregistered)
        }
        if (entry.name.startsWith('.'))
          continue
        const fileName = prefix + entry.name
        const file = join(path, entry.name)
        if (entry.isDirectory()) {
          await visit(file, `${fileName}/`)
          continue
        }
        if (!entry.isFile() || pending.delete(`${id}\n${fileName}`))
          continue
        const list = additions.get(id) ?? []
        list.push({ fileName, mtime: (await stat(file)).mtimeMs })
        additions.set(id, list)
      }
    }
    try {
      await visit(dir, '')
    }
    catch (error) {
      attLog.warn(`附件目录扫描失败: ${dir}`, error)
    }
  })
  for (const r of pending.values()) {
    // 隐藏目录、大小写差异或目录扫描失败均不能作为删行依据。
    try {
      if (statSync(attachmentPath(core, r.item_id, r.file_name), { throwIfNoEntry: false }))
        continue
    }
    catch (error) {
      attLog.warn(`附件状态无法确认，保留登记行: ${r.id}`, error)
      if (intentionallyMissing.has(r.id))
        stillMissing.add(r.id)
      continue
    }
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
  for (const [entry, orphans] of additions) {
    orphans.sort((a, b) => a.mtime - b.mtime || a.fileName.localeCompare(b.fileName))
    for (const { fileName } of orphans) {
      const ext = extname(fileName).slice(1).toLowerCase()
      try {
        if (!existsSync(attachmentPath(core, entry, fileName)))
          continue
        insertAttachment(core.handle, entry, ext, fileName)
        attLog.info(`启动修复：采纳无行文件为附件: item=${entry} file=${fileName}`)
      }
      catch (e) {
        attLog.warn(`启动修复：孤儿文件采纳失败（保持无行状态）: item=${entry} file=${fileName}: ${String((e as Error)?.message ?? e)}`)
      }
    }
  }
  for (const [id, entries] of assets)
    repairPastedImageFolder(core, id, entries)
  return stillMissing
}

/**
 * @description 收敛 `.assets` 粘贴图片目录：清理崩溃残留的临时文件，并采纳缺行的合法图片。
 * @param core 存储上下文。
 * @param id 论文 id。
 * @param entries 扫描时未找到登记行的文件。
 */
function repairPastedImageFolder(core: Core, id: string, entries: Dirent[]): void {
  const folder = attachmentPath(core, id, PASTED_IMAGE_FOLDER)
  for (const entry of entries) {
    if (entry.name.startsWith('.paperbrain-image-') && entry.name.endsWith('.tmp')) {
      try {
        rmSync(join(folder, entry.name), { force: true })
        attLog.info(`启动修复：清理图片临时残留: item=${id} file=${entry.name}`)
      }
      catch (error) {
        attLog.warn(`启动修复：图片临时残留清理失败: item=${id} file=${entry.name}: ${String((error as Error)?.message ?? error)}`)
      }
      continue
    }
    if (!isPastedImageFileName(entry.name))
      continue
    const fileName = `${PASTED_IMAGE_FOLDER}/${entry.name}`
    try {
      if (!existsSync(attachmentPath(core, id, fileName)))
        continue
      insertAttachment(core.handle, id, extname(entry.name).slice(1).toLowerCase(), fileName)
      attLog.info(`启动修复：采纳无行粘贴图片: item=${id} file=${fileName}`)
    }
    catch (error) {
      attLog.warn(`启动修复：粘贴图片采纳失败: item=${id} file=${fileName}: ${String((error as Error)?.message ?? error)}`)
    }
  }
}

/**
 * @description 切换论文主附件，新主附件为 PDF 时按设置为该论文的各 PDF 补齐缺失的提取任务。
 * @param deps 附件业务依赖。
 * @param id 论文 id。
 * @param attachmentId 目标附件 id。
 * @returns 切换后的附件清单。
 * @remarks 切换主附件不会取消其他 PDF 的提取任务，也不会清除已有提取产物。
 */
export function setMainAttachment(deps: AttachmentDeps, id: string, attachmentId: string): Json {
  switchMainAttachment(deps.core.handle, id, attachmentId)
  const next = getAttachment(deps.core.handle, attachmentId)
  if (next?.ext === 'pdf')
    deps.hooks.onAttachmentsChanged(id)
  deps.emit('server-changed', null) // 附件主标记刷新
  return listAttachments(deps.core, id)
}
