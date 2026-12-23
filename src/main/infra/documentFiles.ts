import { randomUUID } from 'node:crypto'
import { lstatSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileVersion } from './fileVersion'

const editors = new Map<string, { id: number, dirty: boolean }>()

/**
 * @description 读取应用内的编辑归属，Windows 文件路径不区分大小写。
 */
export function documentOwner(path: string) {
  return editors.get(process.platform === 'win32'
    ? path.toLowerCase()
    : path)
}

/**
 * @description 更新编辑登记，拒绝其他视图释放或覆盖当前编辑器。
 */
export function registerDocument(path: string, id: number, state: 'clean' | 'dirty' | 'release'): boolean {
  const key = process.platform === 'win32'
    ? path.toLowerCase()
    : path
  const owner = editors.get(key)
  if (owner && owner.id !== id)
    return false
  if (state === 'release')
    editors.delete(key)
  else
    editors.set(key, { id, dirty: state === 'dirty' })
  return true
}

/**
 * @description 视图退出或重新加载时清除其编辑登记。
 */
export function releaseDocuments(id: number): void {
  for (const [path, owner] of editors) {
    if (owner.id === id)
      editors.delete(path)
  }
}

/**
 * @description 后台操作提交前再次检查编辑器草稿。
 */
export function checkDraft(path: string): void {
  if (documentOwner(path)?.dirty)
    throw new Error('文件有未保存的修改，请保存后重试')
}

/**
 * @description 同一主进程内串行完成最终版本核对与替换，外部删除时禁止隐式重建。
 * @returns 内容冲突时返回磁盘原文。
 */
export function commitDocument(path: string, content: string, expected: string): string | null {
  const stat = lstatSync(path)
  if (!stat.isFile())
    throw new Error('仅可保存普通文件')
  const version = fileVersion(path)
  const latest = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(readFileSync(path))
  if (latest === content)
    return null
  if (latest !== expected)
    return latest
  const temp = join(dirname(path), `.${randomUUID()}.tmp`)
  try {
    writeFileSync(temp, content, { flag: 'wx', mode: stat.mode })
    if (version !== fileVersion(path))
      throw new Error('文件在保存期间发生变化，请重新读取')
    renameSync(temp, path)
    return null
  }
  finally {
    rmSync(temp, { force: true })
  }
}
