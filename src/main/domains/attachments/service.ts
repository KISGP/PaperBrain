import { readdir } from 'node:fs/promises'
import { isAbsolute, join, relative, sep } from 'node:path'
import { inspectAttachmentPath } from '@main/domains/attachments/fileState'
import { createNamedAttachment } from '@main/domains/attachments/naming'
import { checkAttachmentOperation, reconcileAttachments } from '@main/domains/attachments/reconcile'
import {
  allAttachments,
  attachmentsByFileName,
  defaultPdfAttachment,
  getAttachment,
  getAttachmentByItem,
  getMainAttachment,
  listAttachmentRows,
  paperExists,
  switchMainAttachment,
} from '@main/domains/attachments/repos'
import { type AttachmentDeps } from '@main/domains/attachments/types'
import { captureAttachmentTarget, commitAttachmentDraft, saveAttachmentText } from '@main/domains/attachments/writes'
import { forEachConcurrent } from '@main/infra/concurrent'
import { type Core } from '@main/infra/core'
import { type Json } from '@main/infra/db/client'
import { fileVersion } from '@main/infra/files/version'
import { attachmentPath, attachmentsRoot, resolveFolder } from '@main/infra/paths'
import { isTextAttachment, JSON_CANVAS_EXT, type TextAttachmentKind } from '@shared/lib/attachmentKinds'
import { isPastedImageAttachmentPath, PASTED_IMAGE_FOLDER } from '@shared/lib/markdownImages'
import { sanitizeId } from '@shared/lib/sanitize'
import { type AttachmentRevealTarget, type TextWriteResult } from '@shared/types'
import { shell } from 'electron'
import log from 'electron-log/main'
import {
  type Dirent,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFile,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
} from 'fs-extra'

const attLog = log.scope('attachments')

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
  reconcileAttachments(core, id)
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
  reconcileAttachments(core, id)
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
  const idBefore = getAttachmentByItem(core.handle, id, name)?.id
  const version = fileVersion(path)
  const bytes = await readFile(path)
  if (getAttachmentByItem(core.handle, id, name)?.id !== idBefore || fileVersion(path) !== version)
    throw new Error('读取期间 PDF 已变化，请重新打开')
  return bytes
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
 * @param expectedContent 编辑器最近读取或保存的文件内容。
 * @returns 写入成功标志；磁盘内容已变化时返回最新内容且不写入。
 * @remarks 须已登记为附件，防止写入未纳管路径；版本比较与写入在同一主进程调用中同步完成。
 */
export function writeText(
  core: Core,
  id: string,
  name: string,
  content: string,
  expectedContent: string,
): TextWriteResult {
  if (!isTextAttachment(name))
    throw new Error('仅支持笔记、画布和白板附件')
  if (expectedContent === undefined)
    throw new Error('缺少文档原始版本')
  const latestContent = saveAttachmentText(core, id, name, content, expectedContent)
  if (latestContent !== null)
    return { ok: false, stale: true, latestContent }
  return { ok: true }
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
 * @description 下载开始时固定原附件身份和版本，完成后只允许替换同一目标。
 */
export function preparePdfDownload(core: Core, item: string, name: string): (draft: string) => void {
  checkAttachmentOperation(core, item, name)
  const target = captureAttachmentTarget(core, item, name)
  return (draft) => {
    commitAttachmentDraft(core, target, draft, target.attachmentId ? 'replace' : 'create')
  }
}

/**
 * @description 启动时按条目核对附件，保留缺失登记及同步裁决。
 * @param core 存储上下文。
 * @param intentionallyMissing 内容已裁决为缺失的登记附件标识。
 * @returns 仍存在登记行且内容缺失的裁决附件标识。
 * @remarks 须在任何 renderer 查询前调用；幂等，重复执行无副作用。启动修复期间阅读窗尚未打开，
 * 不会命中被锁定的文件。
 */
export async function repairAttachments(core: Core, intentionallyMissing: Set<string>): Promise<Set<string>> {
  const root = attachmentsRoot(core.dataDir)
  const stillMissing = new Set<string>()
  if (existsSync(root)) {
    const folders = await readdir(root, { withFileTypes: true })
    await forEachConcurrent(folders, 8, async (folder) => {
      const id = folder.name
      if (!folder.isDirectory() || id.startsWith('.') || !paperExists(core.handle, id))
        return
      reconcileAttachments(core, id, 'startup')
      const images = attachmentPath(core, id, PASTED_IMAGE_FOLDER)
      try {
        if (lstatSync(images, { throwIfNoEntry: false })?.isDirectory()) {
          const entries = await readdir(images, { withFileTypes: true })
          repairPastedImageFolder(core, id, entries.filter(entry => entry.isFile()))
        }
      }
      catch (error) {
        attLog.warn('图片资源目录读取失败', error)
      }
    })
  }
  if (intentionallyMissing.size) {
    for (const row of allAttachments(core.handle)) {
      if (!intentionallyMissing.has(row.id))
        continue
      try {
        if (inspectAttachmentPath(root, attachmentPath(core, row.item_id, row.file_name)).kind !== 'file')
          stillMissing.add(row.id)
      }
      catch (error) {
        attLog.warn('无法确认同步附件状态', error)
        stillMissing.add(row.id)
      }
    }
  }
  return stillMissing
}

/**
 * @description 清理粘贴图片目录内崩溃残留的临时文件。
 * @param core 存储上下文。
 * @param id 论文 id。
 * @param entries 粘贴图片目录中的普通文件。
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
