import { isAbsolute, relative, sep } from 'node:path'
import { purgeCover } from '@main/domains/attachments/coverCache'
import { inspectAttachmentPath } from '@main/domains/attachments/fileState'
import { checkAttachmentOperation } from '@main/domains/attachments/reconcile'
import { getAttachmentByItem, getMainAttachment, listAttachmentRows } from '@main/domains/attachments/repos'
import { type AttachmentDeps } from '@main/domains/attachments/types'
import { type Core, isUnsafePathPart } from '@main/infra/core'
import { type Json } from '@main/infra/db/client'
import { attachmentPath, attachmentsRoot, resolveFolder } from '@main/infra/paths'
import { coverVersion } from '@shared/lib/coverVersion'
import { isPastedImageAttachmentPath } from '@shared/lib/markdownImages'
import log from 'electron-log/main'
import { existsSync, lstatSync, realpathSync } from 'fs-extra'
import { deleteEntryOnDisk, moveEntryOnDisk } from './mutations'
import { isPastedImageReferenced, listImageReferenceDocuments } from './pastedImages'
import { coverPdf } from './service'

const attLog = log.scope('attachments')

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
  if (oldName === nextName)
    return { ok: true, name: nextName }
  checkAttachmentOperation(core, id, oldName)
  return moveEntryOnDisk(core, id, oldName, nextName, false)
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
  checkAttachmentOperation(deps.core, id, oldName)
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
  return moveEntryOnDisk(core, id, oldName, nextName, false)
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
  checkAttachmentOperation(deps.core, id, folderName)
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

  return moveEntryOnDisk(core, id, folderName, nextFolder, true)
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
  checkAttachmentOperation(deps.core, id, folderName)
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

  return moveEntryOnDisk(core, id, folderName, nextFolder, true)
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
  checkAttachmentOperation(deps.core, id, folderName)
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

  const remainingPdf = coverPdf(deps.core, id)
  purgeCover(id, remainingPdf
    ? coverVersion(remainingPdf)
    : null)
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

  return await deleteEntryOnDisk(core, id, folderName, true, permanent)
}

/**
 * @description 删除附件文件，清理附件行与本机提取数据，并广播文库变更。
 * @param deps 附件业务依赖。
 * @param id 论文 id。
 * @param name 附件相对路径。
 * @param permanent 是否直接永久删除。
 * @returns 成功结果；文件名非法、附件不存在或文件删除失败时返回 error 或带 warning 的成功态。
 * @remarks 永久删除或移入回收站成功后才清理原登记。主附件被删后提升剩余最早 PDF 并补提取。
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
  checkAttachmentOperation(deps.core, id, name)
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
      : null)
  }
  if (ok) {
    deps.emit('attachments-changed', {
      paperId: id,
      fileNames: [name],
    })
  }
  if (ok && attachmentId) {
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
 * @remarks 永久删除或移入回收站成功后才清理原登记。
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
  return await deleteEntryOnDisk(core, id, name, false, permanent)
}
