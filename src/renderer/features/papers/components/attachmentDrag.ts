/**
 * @description 附件行拖放使用的 DataTransfer 标记。
 */

export const ATTACHMENT_DRAG_TYPE = 'application/x-paperbrain-attachment'

/**
 * @description 写入附件拖放载荷并声明移动意图。
 * @param transfer 浏览器拖放载荷。
 * @param paperId 附件所属论文 id。
 * @param fileName 附件根目录内的相对路径。
 */
export function setAttachmentDrag(
  transfer: DataTransfer,
  paperId: string,
  fileName: string,
): void {
  transfer.effectAllowed = 'move'
  transfer.setData(ATTACHMENT_DRAG_TYPE, JSON.stringify({ paperId, fileName }))
}

/**
 * @description 读取并校验附件拖放载荷。
 * @param transfer 浏览器拖放载荷。
 * @returns 有效附件来源；载荷缺失或损坏时返回 null。
 */
export function getAttachmentDrag(
  transfer: DataTransfer,
): { paperId: string, fileName: string } | null {
  if (!Array.from(transfer.types).includes(ATTACHMENT_DRAG_TYPE))
    return null
  try {
    const value: unknown = JSON.parse(transfer.getData(ATTACHMENT_DRAG_TYPE))
    if (!value || typeof value !== 'object')
      return null
    const payload = value as { paperId?: unknown, fileName?: unknown }
    return typeof payload.paperId === 'string' && typeof payload.fileName === 'string'
      ? { paperId: payload.paperId, fileName: payload.fileName }
      : null
  }
  catch {
    return null
  }
}
