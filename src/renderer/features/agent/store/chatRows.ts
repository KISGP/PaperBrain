/**
 * @description 聊天消息行 ↔ 内存消息互转（全局聊天页与面板两份 store 共用）；msgSeq 全局单调，防跨窗/跨 store 撞号。
 */

import type { AgentMsg } from '@renderer/features/agent/store'
import type { ChatMessage } from '@shared/types'

let msgSeq = 0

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
  return rows.map(r => ({
    id: nextMsgId(),
    role: r.role,
    text: r.text,
    at: Number(r.createdAt) || undefined,
    startedAt: r.startedAt ?? undefined,
    dur: r.dur ?? undefined,
    toolCallId: r.toolCallId ?? undefined,
    output: r.output ?? undefined,
  }))
}

/**
 * @description 内存消息 → 库内行（seq 按数组序重排；createdAt 取消息时间戳）。
 */
export function msgsToRows(chatId: string, msgs: AgentMsg[]): ChatMessage[] {
  const now = String(Date.now())
  return msgs.map((m, seq) => ({
    id: `m${m.id}`,
    sessionId: chatId,
    seq,
    role: m.role,
    text: m.text,
    toolCallId: m.toolCallId ?? null,
    output: m.output ?? null,
    startedAt: m.startedAt ?? null,
    dur: m.dur ?? null,
    createdAt: String(m.at ?? now),
  }))
}
