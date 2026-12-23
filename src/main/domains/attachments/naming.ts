/** @description 附件自动编号、排他发布与登记。 */

import { randomUUID } from 'node:crypto'
import { constants, lstatSync, rmSync, writeFileSync } from 'node:fs'
import { copyFile, mkdtemp, rm } from 'node:fs/promises'
import { dirname, extname, join } from 'node:path'
import { getAttachmentByItem, listAttachmentRows } from '@main/domains/attachments/repos'
import { type Core } from '@main/infra/core'
import { checkDraft, documentOwner } from '@main/infra/documentFiles'
import { isStorageFrozen } from '@main/infra/freeze'
import { attachmentPath } from '@main/infra/paths'
import log from 'electron-log/main'
import { checkedPath, publishNewAttachment, recoverMutation, updateAttachmentContent } from './mutations'

const namingLog = log.scope('attachments')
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
    const temporary = 'temporary' in source
      ? source.temporary
      : join(dirname(path), `.paperbrain-write-${randomUUID()}.tmp`)
    let created = false
    try {
      if ('text' in source) {
        writeFileSync(temporary, source.text, { flag: 'wx' })
        created = true
      }
      publishNewAttachment(core, id, fileName, temporary, options?.isMain)
      return fileName
    }
    catch (error) {
      if (!options?.exact && (error as NodeJS.ErrnoException).code === 'EEXIST')
        continue
      throw error
    }
    finally {
      if (created)
        rmSync(temporary, { force: true })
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
    if (!row) {
      publishNewAttachment(core, item, name, temporary, undefined, owner.id)
    }
    else {
      updateAttachmentContent(core, item, name, row.id, null, temporary, owner.id)
    }
  }
  finally {
    rmSync(temporary, { force: true })
  }
}
