/**
 * @description 聊天窗接管快照的 IPC 分片，按 UTF-16 码元切分，拼接后再解析。
 */
export const CHAT_PART_SIZE = 256 * 1024

/**
 * @description 传输标识隔离同一窗口内交错的快照。
 */
export interface ChatPart {
  /** 单次传输标识。 */
  id: string
  /** 从零开始的序号。 */
  index: number
  /** 当前片段。 */
  data: string
  /** 是否已到末尾。 */
  last: boolean
}

/**
 * @description 校验有序片段，超时、中断和重复序号都不会交付半份会话。
 */
export class ChatParts {
  private readonly pending = new Map<string, { data: string[], timer: ReturnType<typeof setTimeout> }>()

  /**
   * @description 收齐时交出完整分片，未完成的传输在空闲一分钟后释放。
   */
  accept(part: ChatPart): string[] | null {
    if (!part || typeof part.id !== 'string' || !part.id || typeof part.data !== 'string'
      || part.data.length > CHAT_PART_SIZE || typeof part.last !== 'boolean') {
      throw new Error('聊天快照片段无效')
    }
    const current = this.pending.get(part.id)
    clearTimeout(current?.timer)
    this.pending.delete(part.id)
    const data = current?.data ?? []
    if (part.index !== data.length)
      throw new Error('聊天快照传输中断')
    data.push(part.data)
    if (part.last)
      return data
    const timer = setTimeout(() => this.pending.delete(part.id), 60_000)
    this.pending.set(part.id, { data, timer })
    return null
  }
}
