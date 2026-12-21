/**
 * @description 聊天消息行 ↔ 内存消息互转（全局聊天页与面板两份 store 共用）；msgSeq 全局单调，防跨窗/跨 store 撞号。
 */

import { type AgentMsg } from '@renderer/features/agent/store'
import { logger } from '@renderer/lib/logger'
import { type AgentToolOutput, type ChatMessage, type PromptPart } from '@shared/types'

let msgSeq = 0
const persistedMessages = new WeakSet<AgentMsg>()
const pendingRows = new Map<string, Map<number, { message: AgentMsg, row: ChatMessage }>>()
const writeTimers = new Map<string, number>()
const writeQueues = new Map<string, Promise<void>>()

/**
 * @description 下一个内存消息 id（本 JS 上下文内单调递增）。
 */
export function nextMsgId(): number {
  return ++msgSeq
}

/**
 * @description 库内消息行 → 内存消息（id 重映射为本上下文 msgSeq，避免跨窗撞号）。
 */
export function rowsToMsgs(rows: ChatMessage[]): AgentMsg[] {
  return rows.map((r) => {
    const message: AgentMsg = {
      id: nextMsgId(),
      role: r.role,
      text: r.text,
      at: Number(r.createdAt) || undefined,
      startedAt: r.startedAt ?? undefined,
      dur: r.dur ?? undefined,
      toolCallId: r.toolCallId ?? undefined,
      output: r.output ?? undefined,
      inputParts: r.inputParts ?? undefined,
      incomplete: r.incomplete,
    }
    persistedMessages.add(message)
    return message
  })
}

/**
 * @description 内存消息 → 库内行（seq 按数组序重排；createdAt 取消息时间戳）。
 */
export function msgsToRows(chatId: string, msgs: AgentMsg[]): ChatMessage[] {
  const now = String(Date.now())
  return msgs.map((m, seq) => msgToRow(chatId, m, seq, now))
}

/**
 * @description 将单条内存消息映射为持久化 IPC 行。
 * @param chatId 本地聊天会话标识。
 * @param message 内存消息。
 * @param seq 会话内稳定顺序号。
 * @param fallbackAt 缺少消息时间时使用的毫秒时间。
 * @returns 单条数据库消息行。
 */
export function msgToRow(chatId: string, message: AgentMsg, seq: number, fallbackAt = String(Date.now())): ChatMessage {
  return {
    id: `m${message.id}`,
    sessionId: chatId,
    seq,
    role: message.role,
    text: message.text,
    toolCallId: message.toolCallId ?? null,
    output: message.output ?? null,
    inputParts: message.inputParts ?? null,
    incomplete: message.incomplete === true,
    startedAt: message.startedAt ?? null,
    dur: message.dur ?? null,
    createdAt: String(message.at ?? fallbackAt),
  }
}

/**
 * @description 将一条新用户消息落库，确保前一回合的流式写入已经排空。
 * @param chatId 本地聊天会话标识。
 * @param message 内存用户消息。
 * @param seq 当前消息在会话中的顺序号。
 * @returns 数据库写入完成。
 */
export async function appendChatMessage(chatId: string, message: AgentMsg, seq: number): Promise<void> {
  await flushChatMessageWrites(chatId)
  await window.api.chatMessageAppend(chatId, msgToRow(chatId, message, seq))
  persistedMessages.add(message)
}

/**
 * @description 调度尚未落库的消息行写入；同一顺序号只保留最近的流式快照。
 * @param chatId 本地聊天会话标识。
 * @param messages 内存消息列表。
 */
export function scheduleChatMessageWrites(chatId: string, messages: AgentMsg[]): void {
  let pending = pendingRows.get(chatId)
  if (!pending) {
    pending = new Map()
    pendingRows.set(chatId, pending)
  }
  messages.forEach((message, seq) => {
    if (!persistedMessages.has(message)) {
      pending.set(seq, {
        message,
        row: msgToRow(chatId, message, seq),
      })
    }
  })
  if (!pending.size || writeTimers.has(chatId))
    return
  writeTimers.set(chatId, window.setTimeout(() => {
    writeTimers.delete(chatId)
    void flushChatMessageWrites(chatId).catch((error: unknown) => {
      logger().warn('[agent] 流式消息增量落库失败:', error instanceof Error
        ? error.message
        : String(error))
    })
  }, 120))
}

/**
 * @description 排空某会话的流式消息写入队列。
 * @param chatId 本地聊天会话标识。
 * @returns 所有已排队消息写入完成。
 * @throws IPC 写入失败时抛错，消息仍保持未落库状态以供后续重试。
 */
export async function flushChatMessageWrites(chatId: string): Promise<void> {
  const timer = writeTimers.get(chatId)
  if (timer != null) {
    window.clearTimeout(timer)
    writeTimers.delete(chatId)
  }
  const pending = pendingRows.get(chatId)
  if (!pending?.size) {
    await writeQueues.get(chatId)
    return
  }
  const batch = [
    ...pending.values(),
  ]
  pending.clear()
  const previous = writeQueues.get(chatId) ?? Promise.resolve()
  const current = previous.catch(() => undefined).then(async () => {
    for (const item of batch) {
      await window.api.chatMessageUpsert(chatId, item.row)
      persistedMessages.add(item.message)
    }
  })
  writeQueues.set(chatId, current)
  try {
    await current
  }
  finally {
    if (writeQueues.get(chatId) === current)
      writeQueues.delete(chatId)
    if (!pending.size)
      pendingRows.delete(chatId)
  }
}

/**
 * @description 立即保存当前仍未落库的消息，并清空其会话写入队列。
 * @param chatId 本地聊天会话标识。
 * @param messages 当前完整内存消息列表。
 * @returns 消息落库完成。
 */
export async function persistUnwrittenChatMessages(chatId: string, messages: AgentMsg[]): Promise<void> {
  scheduleChatMessageWrites(chatId, messages)
  await flushChatMessageWrites(chatId)
}

/**
 * @description 构造新 ACP 会话的单条恢复提示，保留历史消息顺序并把用户图片放回各自消息位置。
 * @param history 已保存的本地消息。
 * @param currentParts 本次真实发送的文本与图片块。
 * @returns 供一次 session/prompt 使用的内容块；工具输出只作为文字记录，不调用工具。
 */
export function contextSeedParts(history: AgentMsg[], currentParts: PromptPart[]): PromptPart[] {
  const parts: PromptPart[] = [
    {
      type: 'text',
      text: '以下是 PaperBrain 本地保存的历史记录，仅用于延续对话。工具结果是已完成操作的记录，不要重放历史工具调用。\n',
    },
  ]
  for (const message of history) {
    if (message.role === 'user') {
      parts.push({ type: 'text', text: `\n用户（历史）：\n${message.text}` })
      const images = message.inputParts?.filter(part => part.type === 'image') ?? []
      images.forEach((image, index) => {
        parts.push({ type: 'text', text: `\n用户历史图片 ${index + 1}：` })
        parts.push(image)
      })
    }
    else if (message.role === 'assistant') {
      const status = message.incomplete ? '（未完成的已保存片段）' : ''
      parts.push({ type: 'text', text: `\n\nAgent${status}：\n${message.text}` })
    }
    else if (message.role === 'tool') {
      const output = textToolOutput(message.output)
      if (output)
        parts.push({ type: 'text', text: `\n\n历史工具结果（${message.text}）：\n${output}` })
    }
  }
  parts.push({ type: 'text', text: '\n\n当前用户消息：\n' })
  parts.push(...currentParts)
  return parts
}

/**
 * @description 只抽取已保存工具输出中的文字块。
 * @param output ACP 工具输出块。
 * @returns 拼接后的工具文字；没有文字时返回空串。
 */
function textToolOutput(output: AgentToolOutput[] | undefined): string {
  return output
    ?.filter((part): part is Extract<AgentToolOutput, { type: 'text' }> => part.type === 'text')
    .map(part => part.text)
    .join('\n') ?? ''
}

/**
 * @description 判断旧聊天中是否有文字标签但没有可恢复原图的附件引用。
 * @param messages 聊天消息。
 * @returns 存在缺少原始图片数据的旧附件时为 true。
 */
export function hasMissingLegacyImages(messages: AgentMsg[]): boolean {
  return messages.some((message) => {
    if (message.role !== 'user')
      return false
    const expectedImages = message.text.match(/\[(?:图片|公式|图表|表格)(?: ·|（|\])/g)?.length ?? 0
    const restoredImages = message.inputParts?.filter(part => part.type === 'image').length ?? 0
    return restoredImages < expectedImages
  })
}
