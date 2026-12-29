import { randomUUID } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { mkdtemp } from 'node:fs/promises'
import { basename, dirname, extname, isAbsolute, join } from 'node:path'
import { Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { collectDocumentImageReferences, isImageReferenceDocument, resolveSourcePastedImageReference, rewriteDocumentImageReferences } from '@main/domains/attachments/markdownImageRefs'
import { createNamedAttachment } from '@main/domains/attachments/naming'
import { getAttachmentByItem, paperExists } from '@main/domains/attachments/repos'
import { type Core, type Emitter, isUnsafePathPart } from '@main/infra/core'
import { type Json } from '@main/infra/db/client'
import { fileVersion } from '@main/infra/files/version'
import { isStorageFrozen } from '@main/infra/freeze'
import { attachmentPath, resolveFolder } from '@main/infra/paths'
import { type AttachCopyProgress } from '@shared/events'
import { buildPastedImageAttachmentPath, isPastedImageFileName, PASTED_IMAGE_FOLDER, relativePastedImagePath } from '@shared/lib/markdownImages'
import { hasReservedFileChar } from '@shared/lib/sanitize'
import { type AttachmentCopyResult, type AttachmentSource } from '@shared/types'
import log from 'electron-log/main'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  remove,
  statSync,
  writeFileSync,
} from 'fs-extra'
import { deleteEntryOnDisk } from './mutations'
import { ensurePastedImageAssetsFolder, isPastedImageReferenced, publishAttachmentFile } from './pastedImages'

const attLog = log.scope('attachments')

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

// 回收时同时核对附件标识和文件版本，避免误删后来替换的图片。
interface ImportedImageVersion {
  fileName: string
  attachmentId: string
  version: string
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
 * @description 仅回收本批次创建且仍未被引用的原始图片。
 */
async function discardCreatedImages(core: Core, id: string, images: ImportedImageVersion[], cache: Map<string, ImportedPastedImage>): Promise<void> {
  for (const { fileName, attachmentId, version } of images) {
    try {
      if (isPastedImageReferenced(core, id, fileName))
        continue
      if (getAttachmentByItem(core.handle, id, fileName)?.id !== attachmentId || fileVersion(attachmentPath(core, id, fileName)) !== version)
        continue
      const result = await deleteEntryOnDisk(core, id, fileName, false, true)
      if (result.ok) {
        for (const [source, image] of cache) {
          if (image.fileName === fileName)
            cache.delete(source)
        }
      }
    }
    catch (error) {
      attLog.warn('导入图片回收失败，保留当前内容', error)
    }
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
  await publishAttachmentFile(core, id, temporaryName, fileName, async (temporary) => {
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
  createdImages: ImportedImageVersion[],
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
        const row = getAttachmentByItem(core.handle, id, copied.fileName)
        if (row) {
          createdImages.push({
            fileName: copied.fileName,
            attachmentId: row.id,
            version: fileVersion(attachmentPath(core, id, copied.fileName)),
          })
        }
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
 * @description 校验导入目录与文件，创建目标目录并收集可排队的复制任务。
 * @returns 论文目录、已创建目录数、跳过原因和待复制文件。
 */
function prepareAttachmentImport(
  core: Core,
  id: string,
  sources: AttachmentSource[],
  directories: string[],
) {
  if (!paperExists(core.handle, id))
    throw new Error('论文不存在')
  const folder = resolveFolder(core, id)
  mkdirSync(folder, { recursive: true })
  const skipped: Array<{ path: string, reason: string }> = []
  const directoryParts = Array.from(new Set(directories)).map((directory) => {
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
  return {
    folder,
    directoriesCreated,
    skipped,
    jobs,
  }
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
  const { folder, directoriesCreated, skipped, jobs } = prepareAttachmentImport(core, id, sources, directories)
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
      const createdImages: ImportedImageVersion[] = []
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
          await discardCreatedImages(core, id, createdImages, copiedImages)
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
          await discardCreatedImages(core, id, createdImages, copiedImages)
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
