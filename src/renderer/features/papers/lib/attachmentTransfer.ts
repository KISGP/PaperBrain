import { type AttachmentCopyResult } from '@shared/types'
import toast from 'react-hot-toast'

/**
 * @description 按错误、入队、跳过的优先级生成附件复制提示。
 * @param result 复制请求的即时结果。
 * @returns 提示类型和文案，无需提示时返回 null。
 */
export function summarizeAttachmentTransfer(result: AttachmentCopyResult): {
  type: 'error' | 'success'
  message: string
} | null {
  if (result.error)
    return { type: 'error', message: result.error }
  if (result.queued)
    return { type: 'success', message: '已开始复制附件' }
  if (result.skipped?.length)
    return { type: 'error', message: result.skipped[0].reason }
  return null
}

/**
 * @description 同条目移动附件，跨条目排队复制，移动完成后通知调用方刷新。
 * @param options 来源附件、目标条目与目录，以及移动后的刷新回调。
 * @returns 批量拖入能否继续处理后续文件，仅抛出异常时中止。
 */
export async function moveOrCopyAttachment(options: {
  sourcePaperId: string
  fileName: string
  targetPaperId: string
  targetFolder: string
  onMoved?: () => void
}): Promise<boolean> {
  const { sourcePaperId, fileName, targetPaperId, targetFolder, onMoved } = options
  try {
    if (sourcePaperId !== targetPaperId) {
      const result = await window.api.copyAttachment(sourcePaperId, fileName, targetPaperId, targetFolder)
      const notice = summarizeAttachmentTransfer(result)
      if (notice)
        toast[notice.type](notice.message)
      return true
    }

    const parent = fileName.slice(0, Math.max(0, fileName.lastIndexOf('/')))
    if (parent === targetFolder)
      return true
    const result = await window.api.moveAttachment(sourcePaperId, fileName, targetFolder)
    if (result.error) {
      toast.error(result.error)
      return true
    }
    if (result.warning)
      toast.error(result.warning)
    else toast.success('附件已移动')
    onMoved?.()
    return true
  }
  catch (e) {
    toast.error(String((e as Error)?.message || e))
    return false
  }
}
