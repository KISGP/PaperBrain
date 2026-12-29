import { randomUUID } from 'node:crypto'
import { extname } from 'node:path'
import { collectPastedImageReferences, isImageReferenceDocument } from '@main/domains/attachments/markdownImageRefs'
import { createNamedAttachment } from '@main/domains/attachments/naming'
import { getAttachmentByItem, listAttachmentRows, paperExists } from '@main/domains/attachments/repos'
import { type Core } from '@main/infra/core'
import { attachmentPath, resolveFolder } from '@main/infra/paths'
import { buildPastedImageAttachmentPath, isPastedImageAttachmentPath, MAX_PASTED_IMAGE_BYTES, PASTED_IMAGE_FOLDER, pastedImageExtension, pastedImageMimeType } from '@shared/lib/markdownImages'
import { existsSync, lstatSync, mkdirSync, rmSync, writeFileSync } from 'fs-extra'
import { readText } from './service'

/**
 * @description 列出论文中支持引用粘贴图片的已登记文档。
 * @param core 存储上下文。
 * @param id 论文 id。
 * @returns 文档的附件相对路径。
 */
export function listImageReferenceDocuments(core: Core, id: string): string[] {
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
export function isPastedImageReferenced(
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
 * @description 创建并验证论文 `.assets` 目录。
 * @param core 存储上下文。
 * @param id 论文 id。
 * @returns 普通目录的绝对路径。
 * @remarks 论文目录与 `.assets` 均拒绝符号链接。
 */
export function ensurePastedImageAssetsFolder(core: Core, id: string): string {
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
 * @param write 写入临时文件的动作。
 * @returns 发布完成。
 * @remarks 图片名称参与文档引用，排他发布时禁止自动编号。
 */
export async function publishAttachmentFile(
  core: Core,
  id: string,
  temporaryName: string,
  fileName: string,
  write: (temporaryPath: string) => void | Promise<void>,
): Promise<void> {
  const temporary = attachmentPath(core, id, temporaryName)
  try {
    await write(temporary)
    createNamedAttachment(core, id, fileName, { temporary }, { exact: true })
  }
  finally {
    rmSync(temporary, { force: true })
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
  await publishAttachmentFile(core, id, temporaryName, fileName, (temporary) => {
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
