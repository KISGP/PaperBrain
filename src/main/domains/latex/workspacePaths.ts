import { isAbsolute, join, relative } from 'node:path'
import { type Core } from '@main/infra/core'
import { resolveFolder } from '@main/infra/paths'
import { missingLatexFileMessage } from '@shared/lib/latexSources'
import { hasReservedFileChar } from '@shared/lib/sanitize'
import log from 'electron-log/main'
import { existsSync, lstatSync } from 'fs-extra'

const latexLog = log.scope('latex')

/**
 * @description 校验附件相对路径并返回规范化片段。
 * @param value 附件根或工作区内的相对路径。
 * @param allowEmpty 是否允许表示附件根目录的空路径。
 * @returns 由正斜杠分隔的安全路径片段。
 */
export function pathParts(value: string, allowEmpty = false): string[] {
  if (!value && allowEmpty)
    return []
  const parts = value.split('/')
  if (
    !value
    || value.includes('\\')
    || parts.some(
      part =>
        !part
        || part === '.'
        || part === '..'
        || hasReservedFileChar(part),
    )
  ) {
    throw new Error('LaTeX 工作区路径无效')
  }
  return parts
}

/**
 * @description 解析工作区根目录并拒绝软链接目录。
 * @param core 存储上下文。
 * @param paperId 条目 id。
 * @param workspaceRoot 工作区相对附件目录的路径。
 * @returns 已存在的工作区绝对路径。
 */
export function workspaceDirectory(core: Core, paperId: string, workspaceRoot: string): string {
  const base = resolveFolder(core, paperId)
  let current = base
  for (const part of pathParts(workspaceRoot, true)) {
    current = join(current, part)
    const st = lstatSync(current)
    if (!st.isDirectory() || st.isSymbolicLink())
      throw new Error('LaTeX 工作区目录无效')
  }
  const rel = relative(base, current)
  if (rel.startsWith('..') || isAbsolute(rel))
    throw new Error('LaTeX 工作区路径越界')
  if (!existsSync(current))
    throw new Error('LaTeX 工作区不存在')
  const rootStat = lstatSync(current)
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink())
    throw new Error('LaTeX 工作区不存在或不是普通文件夹')
  return current
}

/**
 * @description 解析工作区内的普通文件并拒绝目录跳转或软链接。
 * @param root 工作区绝对路径。
 * @param fileName 工作区内的相对文件路径。
 * @returns 已存在的普通文件绝对路径。
 */
export function workspaceFile(root: string, fileName: string, label = 'LaTeX 文件'): string {
  const parts = pathParts(fileName)
  let current = root
  for (const [index, part] of parts.entries()) {
    current = join(current, part)
    // 缺失路径统一给业务提示:直接 lstat 抛出的 ENOENT 会携带本机绝对路径
    let st
    try {
      st = lstatSync(current)
    }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT')
        throw new Error(missingLatexFileMessage(fileName, label))
      latexLog.warn('工作区文件读取失败', error)
      throw new Error(`无法访问${label}：${fileName}`)
    }
    if (st.isSymbolicLink())
      throw new Error('LaTeX 工作区不支持软链接文件')
    if (index < parts.length - 1 && !st.isDirectory())
      throw new Error('文件路径中的目录不存在')
    if (index === parts.length - 1 && !st.isFile())
      throw new Error(`${label}不是普通文件：${fileName}`)
  }
  const rel = relative(root, current)
  if (rel.startsWith('..') || isAbsolute(rel))
    throw new Error('LaTeX 文件路径越界')
  return current
}

/**
 * @description 解析工作区内的条目路径并校验包含性与软链接。
 * @param root 工作区绝对根目录。
 * @param entryPath 工作区相对路径。
 * @param allowMissing 是否允许最后一级不存在。
 * @returns 条目绝对路径。
 */
export function workspaceEntryPath(root: string, entryPath: string, allowMissing = false): string {
  const parts = pathParts(entryPath)
  let current = root
  for (const [index, part] of parts.entries()) {
    current = join(current, part)
    let stat
    try {
      stat = lstatSync(current)
    }
    catch (e) {
      if (allowMissing && index === parts.length - 1 && (e as NodeJS.ErrnoException).code === 'ENOENT') {
        return current
      }
      throw e
    }
    if (stat.isSymbolicLink())
      throw new Error('LaTeX 工作区不支持软链接')
    if (index < parts.length - 1 && !stat.isDirectory())
      throw new Error('文件路径中的目录不存在')
    if (index === parts.length - 1 && !stat.isDirectory() && !stat.isFile()) {
      throw new Error('LaTeX 工作区条目类型无效')
    }
  }
  const rel = relative(root, current)
  if (!rel || rel.startsWith('..') || isAbsolute(rel))
    throw new Error('LaTeX 文件路径越界')
  return current
}

/**
 * @description 解析工作区目录路径。
 * @param root 工作区绝对根目录。
 * @param directoryPath 工作区相对目录；空串表示根目录。
 * @returns 目录绝对路径。
 */
export function workspaceDirectoryPath(root: string, directoryPath: string): string {
  if (!directoryPath)
    return root
  const path = workspaceEntryPath(root, directoryPath)
  if (!lstatSync(path).isDirectory())
    throw new Error('目标不是文件夹')
  return path
}

/**
 * @description 组合工作区条目在附件根下的相对路径。
 * @param workspaceRoot 工作区相对目录。
 * @param entryPath 工作区内条目路径。
 * @returns 附件登记名。
 */
export function workspaceAttachmentName(workspaceRoot: string, entryPath: string): string {
  return workspaceRoot
    ? `${workspaceRoot}/${entryPath}`
    : entryPath
}

/**
 * @description 判断工作区条目是否存在（不跟随软链接）。
 * @param path 条目绝对路径。
 * @returns 存在时为 true。
 */
export function entryExists(path: string): boolean {
  try {
    lstatSync(path)
    return true
  }
  catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT')
      return false
    throw e
  }
}

/**
 * @description 校验条目名不含路径段且不以点开头。
 * @param name 用户输入名称。
 * @throws 名称非法时抛错。
 */
export function safeEntryName(name: string): void {
  if (name.startsWith('.'))
    throw new Error('文件名不能以点开头')
  if (pathParts(name).length !== 1)
    throw new Error('文件名无效')
}
