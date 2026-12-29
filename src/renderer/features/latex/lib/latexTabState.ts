import { logger } from '@renderer/lib/logger'
import { getLatexWorkspacePreviewInfo } from '@shared/lib/latexWorkspacePreview'
import { type LatexWorkspaceEntry } from '@shared/types'

interface TabState {
  paths: string[]
  active: string
}

function keyFor(paperId: string, root: string): string {
  return `pb:latexTabs:${encodeURIComponent(paperId)}:${encodeURIComponent(root)}`
}

function readState(paperId: string, root: string): TabState | null {
  try {
    const raw = localStorage.getItem(keyFor(paperId, root))
    if (raw === null)
      return null
    const value: unknown = JSON.parse(raw)
    if (value && typeof value === 'object' && 'paths' in value && 'active' in value) {
      const { paths, active } = value
      if (Array.isArray(paths)
        && paths.every((path: unknown): path is string => typeof path === 'string' && path.length > 0)
        && typeof active === 'string'
        && (paths.length
          ? paths.includes(active)
          : !active)) {
        return { paths, active }
      }
    }
    logger().warn('LaTeX 标签记录无效，使用默认入口。')
  }
  catch (error) {
    logger().warn(`读取 LaTeX 标签记录失败：${String(error)}`)
  }
  return null
}

/**
 * @description 根据当前文件树恢复标签，区分用户主动清空与原文件全部失效。
 */
export function restoreLatexTabs(
  paperId: string,
  root: string,
  files: LatexWorkspaceEntry[],
  fallback: string,
  requested: string,
): TabState {
  const saved = readState(paperId, root)
  const available = new Set(files.filter(file => file.editable || getLatexWorkspacePreviewInfo(file.path)).map(file => file.path))
  const paths = [
    ...new Set(saved?.paths.filter(path => available.has(path))),
  ]
  if (requested && available.has(requested)) {
    if (!paths.includes(requested))
      paths.push(requested)
    return { paths, active: requested }
  }
  if (!paths.length && saved?.paths.length !== 0 && fallback)
    paths.push(fallback)
  return {
    paths,
    active: saved && paths.includes(saved.active)
      ? saved.active
      : paths[0] ?? '',
  }
}

/**
 * @description 仅保存工作区的有序相对路径和当前选中项。
 */
export function saveLatexTabs(paperId: string, root: string, state: TabState): void {
  try {
    localStorage.setItem(keyFor(paperId, root), JSON.stringify(state))
  }
  catch (error) {
    logger().warn(`保存 LaTeX 标签记录失败：${String(error)}`)
  }
}
