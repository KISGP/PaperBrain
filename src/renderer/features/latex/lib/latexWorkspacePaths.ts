import { type LatexWorkspaceTabItem } from '@renderer/features/latex/components/LatexDockviewPanels'
import { type LatexWorkspaceEntry } from '@shared/types'

/**
 * @description 为工作区文件生成跨论文唯一的缓冲键。
 * @param paperId 论文条目 id。
 * @param workspaceRoot 工作区相对路径。
 * @param fileName 文件相对路径。
 * @returns 可用于缓冲映射的键。
 */
export function getWorkspaceSourceKey(paperId: string, workspaceRoot: string, fileName: string): string {
  return JSON.stringify([paperId, workspaceRoot, fileName])
}

/**
 * @description 去除重复路径和已选目录下的子项。
 */
export function normalizeBatchPaths(paths: string[], entries: LatexWorkspaceEntry[]): string[] {
  const selected = [
    ...new Set(paths),
  ].filter(path => entries.some(entry => entry.path === path))
  const selectedSet = new Set(selected)
  const directories = new Set(entries.filter(entry => entry.directory).map(entry => entry.path))
  return selected.filter((path) => {
    let parent = path.slice(0, path.lastIndexOf('/'))
    while (parent) {
      if (selectedSet.has(parent) && directories.has(parent))
        return false
      parent = parent.slice(0, parent.lastIndexOf('/'))
    }
    return true
  })
}

/**
 * @description 判断路径是否位于指定条目下。
 */
export function pathUnderEntry(path: string, entryPath: string): boolean {
  return path === entryPath || path.startsWith(`${entryPath}/`)
}

/**
 * @description 获取工作区相对路径的父目录。
 */
export function parentWorkspacePath(path: string): string {
  const separator = path.lastIndexOf('/')
  if (separator < 0)
    return ''
  return path.slice(0, separator)
}

/**
 * @description 判断条目是否包含目标路径。
 */
export function entryContainsPath(entry: { path: string, directory: boolean }, path: string): boolean {
  return entry.directory
    ? pathUnderEntry(path, entry.path)
    : path === entry.path
}

/**
 * @description 将条目和子路径映射到新位置。
 */
export function remapPathUnderEntry(path: string, entryPath: string, nextEntryPath: string): string {
  return pathUnderEntry(path, entryPath)
    ? `${nextEntryPath}${path.slice(entryPath.length)}`
    : path
}
/**
 * @description 为同名标签补充父目录。
 */
export function getTabTitle(fileName: string, tabs: LatexWorkspaceTabItem[]): string {
  const separatorIndex = fileName.lastIndexOf('/')
  const baseName = fileName.slice(fileName.lastIndexOf('/') + 1)
  const duplicateName = tabs.some(
    tab => tab.fileName !== fileName
      && tab.fileName.slice(tab.fileName.lastIndexOf('/') + 1) === baseName,
  )
  const parent = separatorIndex < 0
    ? '.'
    : fileName.slice(0, separatorIndex) || '.'
  return duplicateName
    ? `${baseName} · ${parent}`
    : baseName
}
