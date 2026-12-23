import { randomUUID } from 'node:crypto'
import { lstatSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, sep } from 'node:path'
import { fileVersion } from './files/version'

/**
 * @description 成组迁移编辑归属，路径互换时先读取全部旧归属。
 */
export function remapDocuments(paths: Array<{ from: string, to: string }>): void {
  const changes = paths.map(path => ({
    ...path,
    owner: documentOwner(path.from),
  }))
  for (const { from, owner } of changes) {
    if (owner)
      registerDocument(from, owner.id, 'release')
  }
  for (const { to, owner } of changes) {
    if (owner)
      registerDocument(to, owner.id, owner.dirty ? 'dirty' : 'clean', owner.attachmentId)
  }
}

interface Editor {
  id: number
  dirty: boolean
  path: string
  attachmentId?: string
}
const editors = new Map<string, Editor>()
const paths = new Map<string, string>()

/**
 * @description 路径索引仅用于解析磁盘操作，已登记的编辑会话按附件身份持有。
 */
function pathKey(path: string): string {
  return process.platform === 'win32'
    ? path.toLowerCase()
    : path
}

/**
 * @description 从当前物理位置读取编辑归属。
 */
export function documentOwner(path: string): Editor | undefined {
  const key = paths.get(pathKey(path))
  return key
    ? editors.get(key)
    : undefined
}

/**
 * @description 编辑归属只能通过显式迁移改变位置，未登记会话在首次登记时原位升级。
 */
export function registerDocument(path: string, id: number, state: 'clean' | 'dirty' | 'release', attachmentId?: string): boolean {
  const name = pathKey(path)
  const previous = paths.get(name)
  const owner = documentOwner(path)
  if (owner && (owner.id !== id || (owner.attachmentId && attachmentId !== owner.attachmentId && state !== 'release')))
    return false
  const key = attachmentId
    ? `id:${attachmentId}`
    : `path:${name}`
  if (state !== 'release' && editors.has(key) && previous !== key)
    return false
  if (previous && (state === 'release' || key !== previous)) {
    editors.delete(previous)
    paths.delete(name)
  }
  if (state !== 'release') {
    paths.set(name, key)
    editors.set(key, {
      id,
      path: name,
      dirty: state === 'dirty',
      attachmentId,
    })
  }
  return true
}

/**
 * @description 视图退出或重新加载时同时释放身份和位置索引。
 */
export function releaseDocuments(id: number): void {
  for (const [key, owner] of editors) {
    if (owner.id === id) {
      editors.delete(key)
      paths.delete(owner.path)
    }
  }
}

/**
 * @description 后台操作提交前再次检查编辑器草稿。
 */
export function checkDraft(path: string, recursive = false): void {
  if (documentOwner(path)?.dirty)
    throw new Error('文件有未保存的修改，请保存后重试')
  if (recursive) {
    const prefix = (process.platform === 'win32'
      ? path.toLowerCase()
      : path) + sep
    for (const owner of editors.values()) {
      if (owner.dirty && owner.path.startsWith(prefix))
        throw new Error('目录中有未保存的修改，请保存后重试')
    }
  }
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
