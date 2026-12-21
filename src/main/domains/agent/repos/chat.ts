/**
 * @description 聊天持久化仓库：chat_sessions 会话 CRUD + chat_messages 整批替换式读写（独立 chats.sqlite）。
 * 消息落库只在 turn 终态发生（渲染层整包提交），无流式增量写路径。
 */

import { chatMessages, chatSessions } from '@main/domains/agent/repos/chatsDb'
import { type DbHandle, newId, nowTs } from '@main/infra/db/client'
import { parseLoose } from '@main/infra/db/mappers'
import { type ChatMessage, type ChatSession } from '@shared/types'
import { and, desc, eq, ne } from 'drizzle-orm'

/**
 * @description 新建会话行（title 固定「新会话」，改名走 renameChatSession）；paperId/fileName 带值为论文绑定会话。
 */
export function createChatSession(
  handle: DbHandle,
  agentId: string,
  cwd: string,
  paperId?: string | null,
  fileName?: string | null,
): ChatSession {
  const row = {
    id: newId(),
    title: '新会话',
    titleSource: 'default' as const,
    agentId,
    acpSessionId: null as string | null,
    cwd,
    paperId: paperId ?? null,
    fileName: paperId
      ? fileName ?? null
      : null,
    createdAt: nowTs(),
    updatedAt: nowTs(),
  }
  handle.db.insert(chatSessions).values(row).run()
  return row
}

/**
 * @description 复用文件最近活跃的会话，或按默认 agent 建立首条会话。
 * @returns 无历史且默认 agent 缺省时返回 null。
 * @remarks 查询与插入共用 IMMEDIATE 事务，并发初始化会复用同一条会话。
 */
export function ensurePaperChatSession(
  handle: DbHandle,
  cwd: string,
  paperId: string,
  fileName: string,
  agentId?: string,
): ChatSession | null {
  return handle.raw.transaction(() => {
    const existing = handle.db
      .select()
      .from(chatSessions)
      .where(and(eq(chatSessions.paperId, paperId), eq(chatSessions.fileName, fileName)))
      .orderBy(desc(chatSessions.updatedAt))
      .limit(1)
      .get()
    if (existing)
      return existing
    return agentId
      ? createChatSession(handle, agentId, cwd, paperId, fileName)
      : null
  }).immediate()
}

/**
 * @description 全部会话（updatedAt 降序 = 最近活跃在前）；全局页/面板各自按 paperId 过滤。
 */
export function listChatSessions(handle: DbHandle): ChatSession[] {
  return handle.db.select().from(chatSessions).orderBy(desc(chatSessions.updatedAt)).all()
}

/**
 * @description 按 id 取会话行；不存在返回 null。
 */
export function getChatSession(handle: DbHandle, id: string): ChatSession | null {
  return handle.db.select().from(chatSessions).where(eq(chatSessions.id, id)).get() ?? null
}

/**
 * @description 会话改名；不存在返回 null。
 */
export function renameChatSession(handle: DbHandle, id: string, title: string): ChatSession | null {
  handle.db.update(chatSessions).set({ title, titleSource: 'manual' }).where(eq(chatSessions.id, id)).run()
  return getChatSession(handle, id)
}

/**
 * @description 仅在标题来源允许时写入自动标题。
 * @param handle 会话库句柄。
 * @param id 本地会话标识。
 * @param title 已规范化的标题。
 * @param source 自动标题来源。
 * @returns 更新后的会话，无变化或不允许更新时返回 null。
 */
export function setAutomaticChatTitle(
  handle: DbHandle,
  id: string,
  title: string,
  source: 'message' | 'agent',
): ChatSession | null {
  const row = getChatSession(handle, id)
  if (!row || row.titleSource === 'manual' || (source === 'message' && row.titleSource !== 'default'))
    return null
  if (row.title === title && row.titleSource === source)
    return null
  const conditions = [
    eq(chatSessions.id, id),
    ne(chatSessions.titleSource, 'manual'),
  ]
  if (source === 'message')
    conditions.push(eq(chatSessions.titleSource, 'default'))
  const changed = handle.db.update(chatSessions).set({ title, titleSource: source }).where(and(...conditions)).run().changes
  return changed
    ? getChatSession(handle, id)
    : null
}

/**
 * @description 删除会话（消息经 FK 级联清除）。
 */
export function deleteChatSession(handle: DbHandle, id: string): boolean {
  return handle.db.delete(chatSessions).where(eq(chatSessions.id, id)).run().changes > 0
}

/**
 * @description 删除某篇论文的全部绑定会话（删论文级联；返回删除行数）。
 */
export function deletePaperChatSessions(handle: DbHandle, paperId: string): number {
  return handle.db.delete(chatSessions).where(eq(chatSessions.paperId, paperId)).run().changes
}

/**
 * @description 空会话原地换绑 agent（仅改 agent_id；调用方须先校验会话无消息）。
 */
export function setChatAgentId(handle: DbHandle, id: string, agentId: string): void {
  handle.db.update(chatSessions).set({ agentId }).where(eq(chatSessions.id, id)).run()
}

/**
 * @description 绑定原生 ACP 会话 id 并对齐 cwd / updatedAt（openChatSession 成功后调用）。
 */
export function bindAcpSession(handle: DbHandle, id: string, acpSessionId: string, cwd: string): void {
  handle.db
    .update(chatSessions)
    .set({
      acpSessionId,
      cwd,
      updatedAt: nowTs(),
    })
    .where(eq(chatSessions.id, id))
    .run()
}

/**
 * @description 刷新 updatedAt（消息落库时调用，驱动会话列表排序）。
 */
export function touchChatSession(handle: DbHandle, id: string): void {
  handle.db.update(chatSessions).set({
    updatedAt: nowTs(),
  }).where(eq(chatSessions.id, id)).run()
}

/**
 * @description 会话消息（seq 升序）；会话不存在返回空数组。
 */
export function listChatMessages(handle: DbHandle, sessionId: string): ChatMessage[] {
  const rows = handle.db
    .select()
    .from(chatMessages)
    .where(eq(chatMessages.sessionId, sessionId))
    .orderBy(chatMessages.seq)
    .all()
  return rows.map(r => ({
    id: r.id,
    sessionId: r.sessionId,
    seq: r.seq,
    role: r.role as ChatMessage['role'],
    text: r.text,
    toolCallId: r.toolCallId,
    output: (parseLoose(r.output, null) as ChatMessage['output']) ?? null,
    startedAt: r.startedAt,
    dur: r.dur,
    createdAt: r.createdAt,
  }))
}

/**
 * @description 整批替换会话消息（单事务：旧行全删 + 按 seq 重写）；output 为 null 时存 NULL。
 * @remarks 消息数超上限（500）时截断保留最新，防止长会话把 IPC 载荷与整批重写拖大。
 */
export function saveChatMessages(handle: DbHandle, sessionId: string, messages: ChatMessage[]): void {
  const capped = messages.slice(-500)
  handle.db.transaction((tx) => {
    tx.delete(chatMessages).where(eq(chatMessages.sessionId, sessionId)).run()
    capped.forEach((m, i) => {
      tx.insert(chatMessages)
        .values({
          id: m.id,
          sessionId,
          seq: i,
          role: m.role,
          text: m.text,
          toolCallId: m.toolCallId,
          output: m.output
            ? JSON.stringify(m.output)
            : null,
          startedAt: m.startedAt,
          dur: m.dur,
          createdAt: m.createdAt,
        })
        .run()
    })
  })
  touchChatSession(handle, sessionId)
}
