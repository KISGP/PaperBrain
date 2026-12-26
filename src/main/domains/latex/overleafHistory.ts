import { lstatSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { isSafeRemotePart } from '@main/domains/latex/overleafFiles'
import { type DbHandle } from '@main/infra/db/client'
import { checkedFilePath, copyExclusive } from '@main/infra/files/operations'
import { dialog } from 'electron'
import log from 'electron-log/main'

const DIRECTORY = 'overleaf-history'
const SIDES = ['local', 'remote', 'base', 'merged'] as const

/**
 * @description 按设备库同步日志编号隔离历史。文件保留 .bak 后缀，避免把备份当作可执行文件。
 */
export function saveOverleafVersion(handle: DbHandle, runId: number, side: typeof SIDES[number], path: string, content: Buffer): void {
  const parts = path.split('/')
  if (!parts.every(isSafeRemotePart) || !Number.isSafeInteger(runId) || runId <= 0)
    throw new Error('同步备份路径无效')
  parts[parts.length - 1] += '.bak'
  const file = checkedFilePath(dirname(handle.raw.name), [
    DIRECTORY,
    String(runId),
    side,
    ...parts,
  ], true)
  writeFileSync(file, content, {
    flag: 'wx',
    flush: true,
    mode: 0o600,
  })
}

/**
 * @description 读取本机同步历史位置，不接受渲染层指定的文件系统路径。
 */
function historyDirectory(handle: DbHandle, runId: number): string {
  if (!Number.isSafeInteger(runId) || runId <= 0)
    throw new Error('无效的同步记录编号')
  return checkedFilePath(dirname(handle.raw.name), [
    DIRECTORY,
    String(runId),
  ], false, true)
}

/**
 * @description 判断这次操作是否生成备份，包括未能提交最终日志的中断任务。
 */
export function hasOverleafHistory(handle: DbHandle, runId: number): boolean {
  try {
    return lstatSync(historyDirectory(handle, runId), { throwIfNoEntry: false })?.isDirectory() === true
  }
  catch (error) {
    log.warn('无法读取 Overleaf 历史目录', error)
    return false
  }
}

/**
 * @description 将指定同步前后的版本恢复到独立新目录，保留原有文件和本地历史。
 */
export async function recoverOverleafCopies(handle: DbHandle, paperId: string, workspaceRoot: string, runId: number): Promise<string | null> {
  const directory = historyDirectory(handle, runId)
  const run = handle.raw.prepare('SELECT id FROM latex_overleaf_runs WHERE id=? AND paper_id=? AND workspace_root=?').get(runId, paperId, workspaceRoot)
  if (!run || !lstatSync(directory).isDirectory())
    throw new Error('未找到该工作区的同步备份')
  const selection = await dialog.showOpenDialog({
    title: '选择恢复位置，将创建新文件夹，保留当前工作区',
    properties: ['openDirectory', 'createDirectory'],
  })
  if (selection.canceled || !selection.filePaths.length)
    return null
  if (!handle.raw.open || historyDirectory(handle, runId) !== directory)
    throw new Error('存储位置已变化，请重新打开同步日志')
  const output = mkdtempSync(join(selection.filePaths[0], `Overleaf-${runId}-`))
  let count = 0
  const visit = (dir: string, prefix: string[]): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (!isSafeRemotePart(entry.name) || entry.isSymbolicLink())
        throw new Error('备份中包含无效路径')
      const parts = [
        ...prefix,
        entry.name,
      ]
      const source = checkedFilePath(directory, parts)
      if (entry.isDirectory()) {
        visit(source, parts)
        continue
      }
      if (!entry.isFile() || !entry.name.endsWith('.bak'))
        throw new Error('备份文件格式无效')
      const name = entry.name.slice(0, -4)
      if (!isSafeRemotePart(name))
        throw new Error('备份文件名无效')
      if (/\.(?:tex|bib|sty|cls|ltx|md|txt|pdf|png|jpe?g)$/i.test(name))
        parts[parts.length - 1] = name
      copyExclusive(source, checkedFilePath(output, parts, true))
      count++
    }
  }
  for (const side of SIDES) {
    const dir = checkedFilePath(directory, [side])
    if (lstatSync(dir, { throwIfNoEntry: false })?.isDirectory())
      visit(dir, [side])
  }
  if (!count)
    throw new Error('该同步记录没有可恢复的备份文件')
  return output
}
