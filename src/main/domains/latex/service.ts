import { extname, join } from 'node:path'
import { TextDecoder } from 'node:util'
import { createEmptyAttachment, createNamedAttachment, getAttachmentByItem, listAttachmentRows, reconcileAttachments, saveAttachmentText } from '@main/domains/attachments'
import { getPaper } from '@main/domains/papers'
import { type Core } from '@main/infra/core'
import { latexOverleafBindings } from '@main/infra/db/drizzle'
import { fileVersion } from '@main/infra/files/version'
import { attachmentPath, resolveFolder } from '@main/infra/paths'
import { isLatexSourceFile } from '@shared/lib/latexSources'
import { getLatexWorkspacePreviewInfo } from '@shared/lib/latexWorkspacePreview'
import { type LatexWorkspaceEntry } from '@shared/types'
import { and, desc, eq, inArray } from 'drizzle-orm'
import { shell } from 'electron'
import log from 'electron-log/main'
import { type Dirent, existsSync, lstatSync, mkdir, mkdirSync, readdirSync, readFile, rmdirSync } from 'fs-extra'
import { entryExists, pathParts, safeEntryName, workspaceAttachmentName, workspaceDirectory, workspaceDirectoryPath, workspaceEntryPath, workspaceFile } from './workspacePaths'

const latexLog = log.scope('latex')

/**
 * @description 判断文件是否命中内建源码与文本扩展名集合。
 * @param fileName 工作区相对文件路径。
 * @returns 命中集合时为真。
 */
function isSourceFile(fileName: string): boolean {
  return isLatexSourceFile(fileName) || extname(fileName).toLowerCase() === '.txt'
}

/**
 * @description 创建并登记自动命名的 LaTeX 项目。
 * @param core 存储上下文。
 * @param paperId 条目 id。
 * @returns 新项目目录与主文件附件路径。
 */
export function createProject(core: Core, paperId: string): { directory: string, fileName: string } {
  if (!getPaper(core.handle, paperId))
    throw new Error('论文不存在')
  const base = resolveFolder(core, paperId)
  mkdirSync(base, { recursive: true })
  reconcileAttachments(core, paperId, 'write')
  const occupied = new Set(listAttachmentRows(core.handle, paperId).map(row => String(row.fileName).split('/')[0]))
  let index = 1
  let directory = ''
  let projectPath = ''
  while (true) {
    directory = index === 1
      ? 'LaTex-Project'
      : `LaTex-Project-${index}`
    projectPath = join(base, directory)
    if (!occupied.has(directory) && !existsSync(projectPath))
      break
    index++
  }
  mkdirSync(projectPath)
  const fileName = `${directory}/main.tex`
  const source = '\\documentclass{article}\n\\begin{document}\nHello, LaTeX!\n\\end{document}\n'
  try {
    createNamedAttachment(core, paperId, fileName, { text: source }, { exact: true })
  }
  catch (error) {
    try {
      rmdirSync(projectPath)
    }
    catch (cleanupError) {
      latexLog.warn('项目目录已有其他内容或不可访问，跳过清理', cleanupError)
    }
    throw error
  }
  return { directory, fileName }
}

/**
 * @description 校验 LaTeX 源码附件并解析它所属的工作区。
 * @param core 存储上下文。
 * @param paperId 条目 id。
 * @param fileName 附件根目录内的源码相对路径。
 * @returns 工作区相对目录与入口文件名。
 * @remarks 绑定目录下的入口使用最近的绑定祖先目录，否则以直接父目录为工作区。
 */
export function resolveOpenedWorkspace(
  core: Core,
  paperId: string,
  fileName: string,
): { workspaceRoot: string, entryFile: string } {
  if (!isLatexSourceFile(fileName))
    throw new Error('不支持的 LaTeX 源码附件类型')
  const parts = pathParts(fileName)
  const attachment = getAttachmentByItem(core.handle, paperId, fileName)
  if (!attachment || attachment.ext.toLowerCase() !== extname(fileName).slice(1).toLowerCase())
    throw new Error('LaTeX 附件不存在')
  const ancestors = parts.slice(0, -1).map((_, i) => parts.slice(0, i + 1).join('/'))
  const parent = ancestors.at(-1) ?? ''
  workspaceDirectory(core, paperId, parent)
  const absoluteFile = attachmentPath(core, paperId, fileName)
  const st = lstatSync(absoluteFile)
  if (!st.isFile() || st.isSymbolicLink())
    throw new Error('LaTeX 附件不是普通文件')
  const binding = ancestors.length
    ? core.localHandle.db.select({ workspaceRoot: latexOverleafBindings.workspaceRoot })
        .from(latexOverleafBindings)
        .where(and(eq(latexOverleafBindings.paperId, paperId), inArray(latexOverleafBindings.workspaceRoot, ancestors)))
        .orderBy(desc(latexOverleafBindings.workspaceRoot))
        .get()
    : undefined
  const workspaceRoot = binding?.workspaceRoot ?? parent
  const entryFile = workspaceRoot
    ? fileName.slice(workspaceRoot.length + 1)
    : fileName
  return { workspaceRoot, entryFile }
}

/**
 * @description 列出工作区文件树，跳过隐藏项与软链接。
 * @param core 存储上下文。
 * @param paperId 条目 id。
 * @param workspaceRoot 工作区相对附件目录的路径。
 * @returns 按目录优先排序的相对路径清单。
 */
export function listWorkspaceFiles(core: Core, paperId: string, workspaceRoot: string): LatexWorkspaceEntry[] {
  const root = workspaceDirectory(core, paperId, workspaceRoot)
  reconcileAttachments(core, paperId)
  const entries: LatexWorkspaceEntry[] = []
  const visit = (folder: string, prefix: string): void => {
    let children: Dirent[]
    try {
      children = readdirSync(folder, { withFileTypes: true })
    }
    catch (e) {
      latexLog.warn(`LaTeX 文件夹读取失败: ${folder}: ${String((e as Error)?.message ?? e)}`)
      return
    }
    children.sort((a, b) =>
      Number(b.isDirectory()) - Number(a.isDirectory())
      || a.name.localeCompare(b.name, 'zh-CN', { numeric: true, sensitivity: 'base' }))
    for (const child of children) {
      if (child.name.startsWith('.') || child.isSymbolicLink())
        continue
      const path = prefix
        ? `${prefix}/${child.name}`
        : child.name
      if (child.isDirectory()) {
        entries.push({
          path,
          name: child.name,
          directory: true,
          editable: false,
        })
        visit(join(folder, child.name), path)
      }
      else if (child.isFile()) {
        entries.push({
          absolutePath: join(folder, child.name),
          path,
          name: child.name,
          directory: false,
          editable: isSourceFile(path) || !getLatexWorkspacePreviewInfo(path),
        })
      }
    }
  }
  visit(root, '')
  return entries
}

/**
 * @description 查询 LaTeX 工作区中的条目类型和附件相对路径。
 * @param core 存储上下文。
 * @param paperId 条目 id。
 * @param workspaceRoot 工作区相对附件目录的路径。
 * @param entryPath 工作区内的文件或文件夹相对路径。
 * @returns 条目路径、附件相对路径与目录标记。
 */
export function getWorkspaceEntryInfo(
  core: Core,
  paperId: string,
  workspaceRoot: string,
  entryPath: string,
): { path: string, fileName: string, directory: boolean } {
  const root = workspaceDirectory(core, paperId, workspaceRoot)
  const path = workspaceEntryPath(root, entryPath)
  const directory = lstatSync(path).isDirectory()
  return {
    path: entryPath,
    fileName: workspaceAttachmentName(workspaceRoot, entryPath),
    directory,
  }
}

/**
 * @description 在系统资源管理器中定位工作区条目或打开所在目录。
 * @param core 存储上下文。
 * @param paperId 条目 id。
 * @param workspaceRoot 工作区相对附件目录的路径。
 * @param entryPath 工作区内的条目相对路径；文件定位所在文件夹并选中，文件夹直接打开，空串表示打开工作区根目录。
 * @returns 成功结果；路径无效或目录无法打开时返回 error。
 */
export async function revealWorkspaceEntry(
  core: Core,
  paperId: string,
  workspaceRoot: string,
  entryPath: string,
): Promise<{ ok: true } | { error: string }> {
  let root: string
  let path = ''
  try {
    root = workspaceDirectory(core, paperId, workspaceRoot)
    if (entryPath)
      path = workspaceEntryPath(root, entryPath)
  }
  catch (e) {
    return {
      error: String((e as Error)?.message ?? e),
    }
  }
  if (!path || lstatSync(path).isDirectory()) {
    const error = await shell.openPath(path || root)
    if (error)
      return { error }
    return { ok: true }
  }
  shell.showItemInFolder(path)
  return { ok: true }
}

/**
 * @description 在 LaTeX 工作区中新建空文件或文件夹。
 * @param core 存储上下文。
 * @param paperId 条目 id。
 * @param workspaceRoot 工作区相对附件目录的路径。
 * @param targetDirectory 新条目所在的工作区相对目录，空串表示工作区根目录。
 * @param name 单个文件或文件夹名称。
 * @param directory 是否创建文件夹。
 * @returns 新条目的工作区相对路径。
 */
export async function createWorkspaceEntry(
  core: Core,
  paperId: string,
  workspaceRoot: string,
  targetDirectory: string,
  name: string,
  directory: boolean,
): Promise<{ path: string, replacedId?: string }> {
  safeEntryName(name)
  const root = workspaceDirectory(core, paperId, workspaceRoot)
  const parent = workspaceDirectoryPath(root, targetDirectory)
  const absolutePath = join(parent, name)
  const entryPath = targetDirectory
    ? `${targetDirectory}/${name}`
    : name
  const fileName = workspaceAttachmentName(workspaceRoot, entryPath)
  if (directory) {
    if (entryExists(absolutePath) || getAttachmentByItem(core.handle, paperId, fileName))
      throw new Error(`已存在同名文件或文件夹：${entryPath}`)
    await mkdir(absolutePath)
  }
  else {
    const replacedId = createEmptyAttachment(core, paperId, fileName)
    return { path: entryPath, replacedId }
  }
  return { path: entryPath }
}

/**
 * @description 读取工作区中的文本文件。
 * @param core 存储上下文。
 * @param paperId 条目 id。
 * @param workspaceRoot 工作区相对附件目录的路径。
 * @param fileName 工作区内的文本相对路径。
 * @returns UTF-8 文件内容。
 */
export async function readSource(core: Core, paperId: string, workspaceRoot: string, fileName: string): Promise<string> {
  if (!isSourceFile(fileName) && getLatexWorkspacePreviewInfo(fileName))
    throw new Error('该文件类型使用资源预览打开')
  const path = workspaceFile(workspaceDirectory(core, paperId, workspaceRoot), fileName)
  const name = workspaceAttachmentName(workspaceRoot, fileName)
  const id = getAttachmentByItem(core.handle, paperId, name)?.id
  const version = fileVersion(path)
  const bytes = await readFile(path)
  if (getAttachmentByItem(core.handle, paperId, name)?.id !== id || fileVersion(path) !== version)
    throw new Error('读取期间文件已变化，请重新打开')
  if (isSourceFile(fileName))
    return bytes.toString('utf8')

  let content: string
  try {
    content = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  }
  catch {
    throw new Error('该文件不是有效的 UTF-8 文本，无法以纯文本打开')
  }
  if (content.includes('\0'))
    throw new Error('该文件包含空字符，无法以纯文本打开')
  return content
}

/**
 * @description 读取工作区中允许预览的图片或 PDF 文件。
 * @param core 存储上下文。
 * @param paperId 条目 id。
 * @param workspaceRoot 工作区相对附件目录的路径。
 * @param fileName 工作区内的媒体文件相对路径。
 * @returns 文件原始字节。
 * @remarks 只允许共享预览类型清单中的文件，并拒绝越界路径与软链接。
 */
export async function readWorkspaceAsset(
  core: Core,
  paperId: string,
  workspaceRoot: string,
  fileName: string,
): Promise<Buffer> {
  if (!getLatexWorkspacePreviewInfo(fileName))
    throw new Error('该文件类型不支持预览')
  const root = workspaceDirectory(core, paperId, workspaceRoot)
  return readFile(workspaceFile(root, fileName))
}

/**
 * @description 将文本安全写回当前附件文件。
 * @param core 存储上下文。
 * @param paperId 条目 id。
 * @param workspaceRoot 工作区相对附件目录的路径。
 * @param fileName 工作区内的文本相对路径。
 * @param content 编辑器中的完整文本。
 * @param expectedContent 写入前文本，用于拒绝覆盖已变化的文件。
 * @returns 是否保存成功。
 */
export function saveSource(
  core: Core,
  paperId: string,
  workspaceRoot: string,
  fileName: string,
  content: string,
  expectedContent: string,
): { ok: boolean } {
  if (!isSourceFile(fileName) && getLatexWorkspacePreviewInfo(fileName))
    throw new Error('该文件类型使用资源预览打开')
  if (content.includes('\0'))
    throw new Error('文本内容不能包含空字符')
  workspaceFile(workspaceDirectory(core, paperId, workspaceRoot), fileName)
  if (expectedContent === undefined)
    throw new Error('缺少源码原始版本')
  if (saveAttachmentText(core, paperId, workspaceAttachmentName(workspaceRoot, fileName), content, expectedContent) !== null)
    throw new Error('文件内容已变化，已跳过写入')
  return { ok: true }
}
