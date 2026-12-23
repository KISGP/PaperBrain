/** @description 附件自动编号、排他发布与登记。 */

import { randomUUID } from 'node:crypto'
import { closeSync, constants, copyFileSync, linkSync, lstatSync, openSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { copyFile, mkdtemp, rm } from 'node:fs/promises'
import { dirname, extname, join } from 'node:path'
import { getAttachmentByItem, insertAttachment, listAttachmentRows } from '@main/domains/attachments/repos'
import { type Core } from '@main/infra/core'
import { checkDraft, documentOwner } from '@main/infra/documentFiles'
import { fileVersion } from '@main/infra/fileVersion'
import { isStorageFrozen } from '@main/infra/freeze'
import { attachmentPath } from '@main/infra/paths'
import log from 'electron-log/main'
import { checkedPath, recoverMutation } from './mutations'
import { rememberPublished } from './snapshot'

const namingLog = log.scope('attachments')
const linkFallbackCodes = new Set([
  'EXDEV',
  'ENOSYS',
  'ENOTSUP',
  'EOPNOTSUPP',
  'EPERM',
  'EMLINK',
])

/**
 * @description 为文件或目录的末级名称追加重名序号。
 * @param name 原始名称。
 * @param index 候选序号，零表示保留原名。
 * @param directory 目录名中的点不视为扩展名分隔符。
 * @returns 文件在最后一个扩展名前编号，目录在末尾编号。
 */
export function numberedAttachmentName(name: string, index: number, directory = false): string {
  if (index === 0)
    return name
  const extension = directory
    ? ''
    : extname(name)
  const stem = name.slice(0, name.length - extension.length)
  return `${stem} (${index})${extension}`
}

/**
 * @description 按序枚举未登记且未占用的附件路径，最终占用由排他创建保证。
 * @param core 存储上下文。
 * @param id 论文标识。
 * @param preferred 首选附件相对路径。
 * @returns 候选附件相对路径及磁盘路径。
 */
function* availableAttachmentTargets(
  core: Core,
  id: string,
  preferred: string,
): Generator<{ fileName: string, path: string }, never> {
  const split = preferred.lastIndexOf('/') + 1
  const prefix = preferred.slice(0, split)
  const leaf = preferred.slice(split)
  const registered = new Set(
    (listAttachmentRows(core.handle, id) as Array<{ fileName: string }>).map(row => row.fileName.toLowerCase()),
  )
  for (let index = 0; ; index++) {
    const fileName = prefix + numberedAttachmentName(leaf, index)
    const path = attachmentPath(core, id, fileName)
    if (!registered.has(fileName.toLowerCase()) && !lstatSync(path, { throwIfNoEntry: false }))
      yield { fileName, path }
  }
}

/**
 * @description 发布已写完的临时文件，文件系统不支持硬链接时仍须排他复制。
 * @param temporary 暂存文件路径，由调用方负责清理。
 * @param path 目标路径。
 */
export function publishExclusive(temporary: string, path: string): void {
  try {
    linkSync(temporary, path)
  }
  catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (!code || !linkFallbackCodes.has(code))
      throw error
    copyFileSync(temporary, path, constants.COPYFILE_EXCL)
  }
}

/**
 * @description 排他创建附件并登记，仅在创建时发生重名才换号重试。
 * @param core 存储上下文。
 * @param id 论文标识。
 * @param preferred 首选附件相对路径。
 * @param source 文本内容或调用方负责清理的已完成临时文件。
 * @param options 主附件登记选项。
 * @returns 实际登记的附件相对路径。
 */
export function createNamedAttachment(
  core: Core,
  id: string,
  preferred: string,
  source: { text: string } | { temporary: string },
  options?: { isMain?: boolean, exact?: boolean },
): string {
  if (isStorageFrozen())
    throw new Error('附件存储不可用')
  recoverMutation(core, id)
  const targets = availableAttachmentTargets(core, id, preferred)
  while (true) {
    const { fileName, path } = targets.next().value
    if (options?.exact && fileName !== preferred)
      throw new Error('同名附件已存在')
    checkedPath(core, id, fileName)
    checkDraft(path)
    let fd: number | undefined
    try {
      if ('temporary' in source)
        publishExclusive(source.temporary, path)
      else
        fd = openSync(path, 'wx')
    }
    catch (error) {
      if (!options?.exact && (error as NodeJS.ErrnoException).code === 'EEXIST')
        continue
      throw error
    }
    let published: string | undefined
    try {
      if (fd !== undefined && 'text' in source) {
        try {
          writeFileSync(fd, source.text, 'utf8')
        }
        finally {
          closeSync(fd)
        }
      }
      published = fileVersion(path)
      const row = core.handle.raw.transaction(() => {
        const inserted = insertAttachment(core.handle, id, extname(fileName).slice(1).toLowerCase(), fileName, options)
        if (!lstatSync(path).isFile() || fileVersion(path) !== published)
          throw new Error('登记期间附件已变化')
        return inserted
      })()
      rememberPublished(core, id, String(row.id), path, fileName, 'temporary' in source
        ? source.temporary
        : undefined)
      return fileName
    }
    catch (error) {
      try {
        if (published && lstatSync(path, { throwIfNoEntry: false })?.isFile() && fileVersion(path) === published)
          rmSync(path, { force: true })
      }
      catch (cleanupError) {
        namingLog.warn(`清理未登记附件失败：${path}：${String(cleanupError)}`)
      }
      throw error
    }
  }
}

/**
 * @description 异步复制到目标目录内的隐藏暂存区，避免扫描到未完成的附件。
 * @param core 存储上下文。
 * @param id 论文标识。
 * @param preferred 首选附件相对路径。
 * @param source 源文件绝对路径。
 * @param options 主附件登记选项。
 * @returns 实际登记的附件相对路径。
 */
export async function copyNamedAttachment(
  core: Core,
  id: string,
  preferred: string,
  source: string,
  options?: { isMain?: boolean },
): Promise<string> {
  const folder = dirname(attachmentPath(core, id, preferred))
  const staging = await mkdtemp(join(folder, '.paperbrain-copy-'))
  try {
    const temporary = join(staging, 'file')
    await copyFile(source, temporary, constants.COPYFILE_EXCL)
    return createNamedAttachment(core, id, preferred, { temporary }, options)
  }
  finally {
    await rm(staging, { recursive: true, force: true }).catch((error: unknown) => {
      namingLog.warn(`清理附件暂存目录失败：${staging}：${String(error)}`)
    })
  }
}

/**
 * @description 导入和同步在异步准备完成后共同复核登记、草稿和磁盘版本。目标缺失时只允许排他发布。
 */
export function commitStagedAttachment(core: Core, item: string, name: string, id: string, version: string | null, draft: string): void {
  if (isStorageFrozen())
    throw new Error('附件存储不可用')
  recoverMutation(core, item)
  const target = checkedPath(core, item, name)
  checkDraft(target)
  if (getAttachmentByItem(core.handle, item, name)?.id !== id)
    throw new Error('附件归属已变化，请重试')
  const current = lstatSync(target, { throwIfNoEntry: false })
  if (current
    ? !current.isFile() || fileVersion(target) !== version
    : version !== null) {
    throw new Error('准备期间本地附件已变化，请重试')
  }
  if (!lstatSync(draft).isFile())
    throw new Error('附件暂存文件不可用')
  if (current) {
    renameSync(draft, target)
  }
  else {
    publishExclusive(draft, target)
    rmSync(draft, { force: true })
  }
  rememberPublished(core, item, id, target, name)
}

/**
 * @description 仅在原附件仍缺失时恢复当前编辑会话，保留原登记及关联。
 */
export function restoreDocument(core: Core, item: string, name: string, content: string): void {
  recoverMutation(core, item)
  const path = checkedPath(core, item, name)
  const row = getAttachmentByItem(core.handle, item, name)
  const owner = documentOwner(path)
  if (!owner || (owner.attachmentId && owner.attachmentId !== row?.id))
    throw new Error('恢复目标已变化，请另存副本')
  const temporary = join(dirname(path), `.restore-${randomUUID()}.tmp`)
  try {
    writeFileSync(temporary, content, { flag: 'wx' })
    if (getAttachmentByItem(core.handle, item, name)?.id !== row?.id)
      throw new Error('恢复期间附件已变化')
    publishExclusive(temporary, path)
    const restored = row ?? insertAttachment(core.handle, item, extname(name).slice(1).toLowerCase(), name)
    rememberPublished(core, item, String(restored.id), path, name, temporary)
  }
  finally {
    rmSync(temporary, { force: true })
  }
}
