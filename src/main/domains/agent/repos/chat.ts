/**
 * @description 聊天持久化仓库：chat_sessions 会话 CRUD + chat_messages 增量读写（独立 chats.sqlite）。
 * 完整消息替换写入保留给兼容调用方，聊天流使用单条追加与按序更新。
 */

import { collectOrphanChatMedia, restoreChatInputParts, storeChatInputParts } from '@main/domains/agent/chatMedia'
import { chatMessages, chatRecoveryMarkers, chatSessions } from '@main/domains/agent/repos/chatsDb'
import { type DbHandle, newId, nowTs } from '@main/infra/db/client'
import { parseLoose } from '@main/infra/db/mappers'
import { type ChatMessage, type ChatRecoveryMarker, type ChatSession } from '@shared/types'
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
    contextSeedPending: false,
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
 * @description 检查会话是否已有可用于重建的本地消息。
 * @param handle chats.sqlite 连接。
 * @param sessionId 本地会话标识。
 * @returns 至少存在一条消息时为 true。
 */
export function hasChatMessages(handle: DbHandle, sessionId: string): boolean {
  return handle.db
    .select({ seq: chatMessages.seq })
    .from(chatMessages)
    .where(eq(chatMessages.sessionId, sessionId))
    .limit(1)
    .get() != null
}

/**
 * @description 读取尚未关闭的历史恢复提示。
 * @param handle chats.sqlite 连接。
 * @param sessionId 本地会话标识。
 * @returns 按消息边界排序的提示。
 */
export function listChatRecoveryMarkers(handle: DbHandle, sessionId: string): ChatRecoveryMarker[] {
  return handle.db.select({ beforeSeq: chatRecoveryMarkers.beforeSeq, pending: chatRecoveryMarkers.pending })
    .from(chatRecoveryMarkers)
    .where(and(eq(chatRecoveryMarkers.sessionId, sessionId), eq(chatRecoveryMarkers.dismissed, false)))
    .orderBy(chatRecoveryMarkers.beforeSeq)
    .all()
}

/**
 * @description 在历史注入边界记录提示，保留同一边界的关闭状态。
 * @param handle chats.sqlite 连接。
 * @param sessionId 本地会话标识。
 * @param beforeSeq 已追加的用户消息顺序号，打开时未追加则省略。
 * @returns 提示发生变化时为 true。
 */
export function recordChatRecoveryMarker(handle: DbHandle, sessionId: string, beforeSeq?: number): boolean {
  const last = handle.db.select({ seq: chatMessages.seq, role: chatMessages.role }).from(chatMessages).where(eq(chatMessages.sessionId, sessionId)).orderBy(desc(chatMessages.seq)).limit(1).get()
  if (!last || (beforeSeq !== undefined && (beforeSeq !== last.seq || last.role !== 'user')))
    return false
  const boundary = beforeSeq ?? last.seq + 1
  if (boundary <= 0)
    return false
  return handle.raw.transaction(() => {
    const removed = handle.db.delete(chatRecoveryMarkers).where(and(
      eq(chatRecoveryMarkers.sessionId, sessionId),
      eq(chatRecoveryMarkers.pending, true),
      ne(chatRecoveryMarkers.beforeSeq, boundary),
    )).run().changes
    const inserted = handle.db.insert(chatRecoveryMarkers).values({ sessionId, beforeSeq: boundary }).onConflictDoNothing().run().changes
    return removed > 0 || inserted > 0
  })()
}

/**
 * @description 关闭指定历史恢复提示，保留记录以避免重复显示。
 * @param handle chats.sqlite 连接。
 * @param sessionId 本地会话标识。
 * @param beforeSeq 提示所在消息边界。
 * @returns 关闭状态发生变化时为 true。
 */
export function dismissChatRecoveryMarker(handle: DbHandle, sessionId: string, beforeSeq: number): boolean {
  return handle.db.update(chatRecoveryMarkers).set({ dismissed: true }).where(and(
    eq(chatRecoveryMarkers.sessionId, sessionId),
    eq(chatRecoveryMarkers.beforeSeq, beforeSeq),
    eq(chatRecoveryMarkers.dismissed, false),
  )).run().changes > 0
}

/**
 * @description 按 chats.sqlite 当前引用清理无主图片文件。
 * @param handle chats.sqlite 连接。
 * @param dataDir chats 数据根目录。
 */
export async function cleanupChatMedia(handle: DbHandle, dataDir: string): Promise<void> {
  await collectOrphanChatMedia(
    dataDir,
    handle.db.select({ parts: chatMessages.inputParts }).from(chatMessages).all().map(row => row.parts ?? ''),
  )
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
  handle.db.update(chatSessions).set({
    agentId,
    acpSessionId: null,
    contextSeedPending: false,
  }).where(eq(chatSessions.id, id)).run()
}

/**
 * @description 绑定原生 ACP 会话 id 并对齐 cwd / updatedAt（openChatSession 成功后调用）。
 */
export function bindAcpSession(handle: DbHandle, id: string, acpSessionId: string, cwd: string, contextSeedPending: boolean): void {
  handle.db
    .update(chatSessions)
    .set({
      acpSessionId,
      cwd,
      contextSeedPending,
      updatedAt: nowTs(),
    })
    .where(eq(chatSessions.id, id))
    .run()
}

/**
 * @description 保留或清除会话的本地历史注入待办。
 * @param handle chats.sqlite 连接。
 * @param id 本地会话标识。
 * @param pending 是否在下次真实发送时注入历史。
 */
export function setContextSeedPending(handle: DbHandle, id: string, pending: boolean): void {
  handle.db.update(chatSessions).set({
    contextSeedPending: pending,
    updatedAt: nowTs(),
  }).where(eq(chatSessions.id, id)).run()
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
export async function listChatMessages(handle: DbHandle, dataDir: string, sessionId: string): Promise<ChatMessage[]> {
  const rows = handle.db
    .select()
    .from(chatMessages)
    .where(eq(chatMessages.sessionId, sessionId))
    .orderBy(chatMessages.seq)
    .all()
  return Promise.all(rows.map(async r => ({
    id: r.id,
    sessionId: r.sessionId,
    seq: r.seq,
    role: r.role as ChatMessage['role'],
    text: r.text,
    toolCallId: r.toolCallId,
    output: (parseLoose(r.output, null) as ChatMessage['output']) ?? null,
    inputParts: await restoreChatInputParts(dataDir, r.inputParts),
    incomplete: r.incomplete,
    startedAt: r.startedAt,
    dur: r.dur,
    createdAt: r.createdAt,
  })))
}

/**
 * @description 整批替换会话消息（单事务：旧行全删 + 按 seq 重写）；output 为 null 时存 NULL。
 */
export async function saveChatMessages(handle: DbHandle, dataDir: string, sessionId: string, messages: ChatMessage[]): Promise<void> {
  try {
    const prepared = await Promise.all(messages.map(async message => ({
      message,
      inputParts: await storeChatInputParts(dataDir, message.inputParts),
    })))
    handle.db.transaction((tx) => {
      const markers = tx.select({ beforeSeq: chatRecoveryMarkers.beforeSeq })
        .from(chatRecoveryMarkers)
        .where(eq(chatRecoveryMarkers.sessionId, sessionId))
        .all()
      if (markers.length) {
        // 整批替换必须保留提示之前的消息及边界对应的消息，避免提示移到错误位置。
        const boundary = Math.max(...markers.map(marker => marker.beforeSeq))
        const previous = tx.select({ seq: chatMessages.seq, role: chatMessages.role, createdAt: chatMessages.createdAt })
          .from(chatMessages)
          .where(eq(chatMessages.sessionId, sessionId))
          .all()
        for (const row of previous) {
          if (row.seq > boundary)
            continue
          const next = messages[row.seq]
          if (!next || next.role !== row.role || next.createdAt !== row.createdAt)
            throw new Error('聊天消息顺序已变化，无法保留历史恢复提示')
        }
        if (messages.length < boundary)
          throw new Error('聊天消息顺序已变化，无法保留历史恢复提示')
      }
      tx.delete(chatMessages).where(eq(chatMessages.sessionId, sessionId)).run()
      prepared.forEach(({ message: m, inputParts }, i) => {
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
            inputParts,
            incomplete: m.incomplete,
            startedAt: m.startedAt,
            dur: m.dur,
            createdAt: m.createdAt,
          })
          .run()
      })
    })
  }
  finally {
    await collectOrphanChatMedia(
      dataDir,
      handle.db.select({ parts: chatMessages.inputParts }).from(chatMessages).all().map(row => row.parts ?? ''),
    )
  }
  touchChatSession(handle, sessionId)
}

/**
 * @description 追加用户消息并原子设置会话恢复待办，确保崩溃在 prompt 前也能重建上下文。
 * @param handle chats.sqlite 连接。
 * @param dataDir chats 附件存储根目录。
 * @param message 要追加的消息；seq 由数据库当前尾行确定。
 * @returns 实际写入的会话内顺序号。
 */
export async function appendChatMessage(handle: DbHandle, dataDir: string, message: ChatMessage): Promise<number> {
  try {
    const inputParts = await storeChatInputParts(dataDir, message.inputParts)
    const last = handle.db
      .select({ seq: chatMessages.seq })
      .from(chatMessages)
      .where(eq(chatMessages.sessionId, message.sessionId))
      .orderBy(desc(chatMessages.seq))
      .limit(1)
      .get()
    const seq = (last?.seq ?? -1) + 1
    if (seq !== message.seq)
      throw new Error('聊天消息顺序已变化，请重试')
    handle.db.transaction((tx) => {
      tx.insert(chatMessages).values(messageValues(message, inputParts, seq)).run()
      tx.update(chatSessions)
        .set({
          contextSeedPending: true,
          updatedAt: nowTs(),
        })
        .where(eq(chatSessions.id, message.sessionId))
        .run()
    })
    return seq
  }
  catch (error) {
    await collectOrphanChatMedia(
      dataDir,
      handle.db.select({ parts: chatMessages.inputParts }).from(chatMessages).all().map(row => row.parts ?? ''),
    )
    throw error
  }
}

/**
 * @description 在本轮消息已完整落库且没有更新的用户消息时清除恢复待办。
 * @param handle chats.sqlite 连接。
 * @param sessionId 本地会话标识。
 * @param userSeq 已完成回合的用户消息顺序号。
 * @returns 没有后续用户消息并成功清除待办时为 true。
 */
export function completeChatTurn(handle: DbHandle, sessionId: string, userSeq: number): boolean {
  const latestUser = handle.db
    .select({ seq: chatMessages.seq })
    .from(chatMessages)
    .where(and(eq(chatMessages.sessionId, sessionId), eq(chatMessages.role, 'user')))
    .orderBy(desc(chatMessages.seq))
    .limit(1)
    .get()
  if (latestUser?.seq !== userSeq)
    return false
  handle.raw.transaction(() => {
    setContextSeedPending(handle, sessionId, false)
    handle.db.update(chatRecoveryMarkers).set({ pending: false }).where(and(
      eq(chatRecoveryMarkers.sessionId, sessionId),
      eq(chatRecoveryMarkers.beforeSeq, userSeq),
      eq(chatRecoveryMarkers.pending, true),
    )).run()
  })()
  return true
}

/**
 * @description 按稳定顺序号更新一条流式消息，避免每个流块重发整段聊天历史。
 * @param handle chats.sqlite 连接。
 * @param dataDir chats 附件存储根目录。
 * @param message 要插入或更新的消息行。
 */
export async function upsertChatMessage(handle: DbHandle, dataDir: string, message: ChatMessage): Promise<void> {
  try {
    const inputParts = await storeChatInputParts(dataDir, message.inputParts)
    const values = messageValues(message, inputParts, message.seq)
    const update = {
      id: values.id,
      role: values.role,
      text: values.text,
      toolCallId: values.toolCallId,
      output: values.output,
      incomplete: values.incomplete,
      startedAt: values.startedAt,
      dur: values.dur,
      createdAt: values.createdAt,
      ...(message.inputParts?.length
        ? { inputParts }
        : {}),
    }
    handle.db.insert(chatMessages).values(values).onConflictDoUpdate({
      target: [chatMessages.sessionId, chatMessages.seq],
      set: update,
    }).run()
    touchChatSession(handle, message.sessionId)
  }
  catch (error) {
    await collectOrphanChatMedia(
      dataDir,
      handle.db.select({ parts: chatMessages.inputParts }).from(chatMessages).all().map(row => row.parts ?? ''),
    )
    throw error
  }
}

/**
 * @description 消息对象 → SQLite 行值。
 */
function messageValues(message: ChatMessage, inputParts: string | null, seq: number) {
  return {
    id: message.id,
    sessionId: message.sessionId,
    seq,
    role: message.role,
    text: message.text,
    toolCallId: message.toolCallId,
    output: message.output
      ? JSON.stringify(message.output)
      : null,
    inputParts,
    incomplete: message.incomplete,
    startedAt: message.startedAt,
    dur: message.dur,
    createdAt: message.createdAt,
  }
}
