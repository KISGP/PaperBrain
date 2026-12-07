/**
 * @description 会话表：chat/文档 → 会话的映射与生命周期（建立单飞、复用查询、按聊天/文档/agent 弃置）。
 * 纯状态与查询，不发起请求——session/new 与 resume 的编排（适配器、桥补绑、注入组装）在编排层。
 */

import type { Session } from '@main/domains/agent/types'
import { svcLog } from '@main/domains/agent/types'

/**
 * @description 会话归属键：`agentId::docKey`（chatSessions/activeByDoc/opening 三映射共用的复合键；只作整键比较）。
 * @param agentId agent id。
 * @param docKey 文档绑定键。
 */
export function sessionKeyOf(agentId: string, docKey: string): string {
  return `${agentId}::${docKey}`
}

export class SessionStore {
  /** sessionId → 会话 */
  private sessions = new Map<string, Session>()
  /** `agentId::chat::<chatId>` → sessionId（会话复用键；同文档多个聊天互不共享） */
  private chatSessions = new Map<string, string>()
  /** `agentId::docKey` → sessionId（MCP 工具按文档解析当前活跃会话） */
  private activeByDoc = new Map<string, string>()
  /** 会话建立单飞（sessionKey → 在途 openSession；避免并发重复 session/new） */
  private opening = new Map<string, Promise<unknown>>()

  /**
   * @description 当前会话总数（空闲回收判定：有会话则不回收适配器）。
   */
  get size(): number {
    return this.sessions.size
  }

  /**
   * @description 按会话 id 取会话；不存在返回 undefined。
   */
  get(sessionId: string): Session | undefined {
    return this.sessions.get(sessionId)
  }

  /**
   * @description 按会话键取已有会话（openSession 复用检查）。
   */
  getByKey(sessionKey: string): Session | undefined {
    const id = this.chatSessions.get(sessionKey)
    return id
      ? this.sessions.get(id)
      : undefined
  }

  /**
   * @description 按 agentId+docKey 解析当前活跃会话（MCP 工具调用；session/new 返回前调用得 null）。
   * @remarks 同文档多个聊天时取最近登记的会话；目标会话被弃置后回落到同文档其余会话。
   */
  bindByDocKey(agentId: string, docKey: string): Session | null {
    const activeId = this.activeByDoc.get(sessionKeyOf(agentId, docKey))
    const active = activeId
      ? this.sessions.get(activeId)
      : undefined
    if (active)
      return active
    for (const session of this.sessions.values()) {
      if (session.agentId === agentId && session.docKey === docKey)
        return session
    }
    return null
  }

  /**
   * @description 登记新会话：sessionId 与 chat 键双写，并把该会话设为文档当前活跃会话。
   * @param session 已建立的会话。
   * @param sessionKey `agentId::chat::<chatId>` 复用键。
   */
  register(session: Session, sessionKey: string): void {
    this.sessions.set(session.id, session)
    this.chatSessions.set(sessionKey, session.id)
    this.activeByDoc.set(sessionKeyOf(session.agentId, session.docKey), session.id)
  }

  /**
   * @description 会话建立单飞：同 key 并发共享同一个在途任务，避免重复 session/new。
   */
  runExclusive<T>(sessionKey: string, task: () => Promise<T>): Promise<T> {
    const inflight = this.opening.get(sessionKey)
    if (inflight)
      return inflight as Promise<T>
    const p = task()
    this.opening.set(sessionKey, p)
    // p 的 rejection 由调用方处理；finally 派生 Promise 必须自吞，避免 unhandledRejection
    void p.finally(() => this.opening.delete(sessionKey)).catch(() => undefined)
    return p
  }

  /**
   * @description 弃置单个会话及其映射；文档活跃会话被弃置时回落到同文档其余会话。
   * @param session 待弃置会话。
   */
  private remove(session: Session): void {
    this.sessions.delete(session.id)
    for (const [key, id] of [...this.chatSessions]) {
      if (id === session.id)
        this.chatSessions.delete(key)
    }
    const docKey = sessionKeyOf(session.agentId, session.docKey)
    if (this.activeByDoc.get(docKey) !== session.id)
      return
    const fallback = [
      ...this.sessions.values(),
    ].find(
      candidate => candidate.agentId === session.agentId && candidate.docKey === session.docKey,
    )
    if (fallback)
      this.activeByDoc.set(docKey, fallback.id)
    else this.activeByDoc.delete(docKey)
  }

  /**
   * @description 文档的最后一张标签关闭时弃置其全部 agent 会话引用（历史已持久化，重开按能力协商恢复）；由主进程在 tab 关闭后清点剩余标签数并调用。
   */
  handleDocClosed(docKey: string): Session[] {
    const removed = [
      ...this.sessions.values(),
    ].filter(session => session.docKey === docKey)
    for (const session of removed) {
      this.remove(session)
      svcLog.info(`会话弃置 agent=${session.agentId} chat=${session.chatId} doc=${docKey}`)
    }
    return removed
  }

  /**
   * @description 清掉该 agent 的会话引用（适配器进程退出/错误时，面板下次 prompt 报过期）。
   */
  dropAgentSessions(agentId: string): void {
    const removed = [
      ...this.sessions.values(),
    ].filter(session => session.agentId === agentId)
    for (const session of removed) this.remove(session)
  }

  /**
   * @description 按聊天 id 弃置单个会话。
   * @param chatId 聊天会话 id。
   * @returns 被弃置的会话。
   */
  dropChatSession(chatId: string): Session[] {
    const removed = [
      ...this.sessions.values(),
    ].filter(session => session.chatId === chatId)
    for (const session of removed) this.remove(session)
    return removed
  }

  /**
   * @description 按论文 id 弃置全部会话引用（删论文级联；会话历史已在库内随论文删除）。
   */
  dropByPaperId(paperId: string): Session[] {
    const removed = [
      ...this.sessions.values(),
    ].filter(session => session.paperId === paperId)
    for (const session of removed) {
      this.remove(session)
      svcLog.info(`会话弃置 agent=${session.agentId} chat=${session.chatId} paper=${paperId}`)
    }
    return removed
  }
}
