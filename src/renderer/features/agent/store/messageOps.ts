/**
 * @description 会话消息累积纯操作（面板 store 与聊天页 store 共用）：工具卡归并与思考追加的
 * 归并规则单点维护，两窗渲染行为不再各自为政。
 */

import { type AgentMsg } from '@renderer/features/agent/store'
import { nextMsgId } from '@renderer/features/agent/store/chatRows'
import { type AgentToolOutput } from '@shared/types'

/**
 * @description 追加一条思考文本：末条是思考则续写，否则新起一条（startedAt 记开始时刻）。
 * @param msgs 现有消息数组（不原地修改）。
 * @param text 增量思考文本。
 * @returns 新消息数组。
 */
export function appendThoughtMsg(msgs: AgentMsg[], text: string): AgentMsg[] {
  const next = [...msgs]
  const last = next[next.length - 1]
  if (last && last.role === 'thought') {
    next[next.length - 1] = { ...last, text: last.text + text, incomplete: true }
  }
  else {
    next.push({
      id: nextMsgId(),
      role: 'thought',
      text,
      at: Date.now(),
      startedAt: Date.now(),
      incomplete: true,
    })
  }
  return next
}

/**
 * @description 写入/更新一条工具消息：同 toolCallId 的「进行中→完成」归并同一条，
 * 无 id 时退回归并相邻同名；输出块随事件整体替换（完成时一次到齐，进行中为空不覆盖已有内容）。
 * @param msgs 现有消息数组（不原地修改）。
 * @param title 工具标题（展示文案）。
 * @param status 工具状态（completed/failed/其他=进行中）。
 * @param toolCallId ACP 调用 id，可空。
 * @param output 工具输出块，可空。
 * @returns 新消息数组。
 */
export function toolNoteMsg(
  msgs: AgentMsg[],
  title: string,
  status: string,
  toolCallId?: string,
  output?: AgentToolOutput[],
): AgentMsg[] {
  const label = status === 'completed'
    ? `${title} 完成`
    : status === 'failed'
      ? `${title} 失败`
      : `${title} 进行中`
  const next = [...msgs]
  let idx = -1
  if (toolCallId) {
    for (let i = next.length - 1; i >= 0; i--) {
      if (next[i].role === 'tool' && next[i].toolCallId === toolCallId) {
        idx = i
        break
      }
    }
  }
  else {
    const last = next[next.length - 1]
    if (last && last.role === 'tool' && last.text.startsWith(title))
      idx = next.length - 1
  }
  const patch = output?.length
    ? { output, incomplete: status !== 'completed' && status !== 'failed' }
    : { incomplete: status !== 'completed' && status !== 'failed' }
  if (idx >= 0) {
    next[idx] = {
      ...next[idx],
      text: label,
      ...patch,
    }
  }
  else {
    next.push({
      id: nextMsgId(),
      role: 'tool',
      text: label,
      at: Date.now(),
      toolCallId,
      ...patch,
    })
  }
  return next
}

/**
 * @description 追加一条内核提示行（role=system）：每条独立成行，不与相邻消息归并。
 * @param msgs 现有消息数组（不原地修改）。
 * @param text 提示文本（首尾空白剔除后入列，空白串不入列）。
 * @returns 新消息数组；文本剔除后为空时原数组原样返回。
 */
export function systemNoteMsg(msgs: AgentMsg[], text: string): AgentMsg[] {
  const trimmed = text.trim()
  if (!trimmed)
    return msgs
  return [
    ...msgs,
    {
      id: nextMsgId(),
      role: 'system',
      text: trimmed,
      at: Date.now(),
    },
  ]
}

/**
 * @description 结算当前回合的思考时长与最终正文耗时。
 * @param msgs 会话消息列表，按发送顺序排列。
 * @param stopReason 代理结束原因，取消或截断时不记录完整回复耗时。
 * @param completedAt 本轮结束的毫秒时间戳。
 * @returns 更新后的消息列表。
 */
export function settleAssistantTurn(msgs: AgentMsg[], stopReason: string | undefined, completedAt: number): AgentMsg[] {
  const next = [...msgs]
  const incomplete = stopReason === 'cancelled'
  const last = next[next.length - 1]
  if (last?.role === 'thought' && last.startedAt != null && last.dur == null) {
    next[next.length - 1] = { ...last, dur: completedAt - last.startedAt, incomplete }
  }

  const userIndex = next.findLastIndex(message => message.role === 'user')
  if (userIndex < 0)
    return next
  const assistantIndex = next.findLastIndex((message, index) => index > userIndex && message.role === 'assistant')
  if (assistantIndex < 0 || !next[assistantIndex].incomplete)
    return next

  const startedAt = next[userIndex].at
  const finished = !incomplete && stopReason !== 'max_tokens' && stopReason !== 'max_turn_requests'
  const duration = finished && startedAt != null && Number.isFinite(startedAt) && startedAt > 0 && completedAt >= startedAt
    ? completedAt - startedAt
    : undefined
  next[assistantIndex] = { ...next[assistantIndex], incomplete, dur: duration }
  return next
}
