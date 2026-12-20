import { type Stats, statSync } from 'node:fs'

type AttachmentPathState
  = | { kind: 'file', stat: Stats }
    | { kind: 'directory' | 'other' | 'missing' }
    | { kind: 'unavailable', error: unknown }

/**
 * @description 检查附件路径，区分文件缺失和存储目录不可用。
 * @param root 附件总目录，用于确认存储位置仍可访问。
 * @param path 已通过附件路径校验的绝对路径。
 * @returns 磁盘状态；无法确认缺失时返回不可用。
 */
export function inspectAttachmentPath(root: string, path: string): AttachmentPathState {
  try {
    const stat = statSync(path)
    if (stat.isFile())
      return { kind: 'file', stat }
    if (stat.isDirectory())
      return { kind: 'directory' }
    return { kind: 'other' }
  }
  catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code !== 'ENOENT' && code !== 'ENOTDIR')
      return { kind: 'unavailable', error }
    try {
      if (statSync(root).isDirectory())
        return { kind: 'missing' }
    }
    catch (rootError) {
      return { kind: 'unavailable', error: rootError }
    }
    return { kind: 'unavailable', error }
  }
}
