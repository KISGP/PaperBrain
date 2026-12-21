/**
 * @description 全局聊天页会话级状态（主窗独立 store，键 = chat_sessions.id，与阅读窗 docKey store 互不引用）。
 * 消息流按稳定顺序增量落库并保留未完成标记；重启后从库加载重放。
 */

import { type AgentConfigOption, type AgentMsg, type ChatAttachDraft, composeRefs } from '@renderer/features/agent/store'
import { appendChatMessage, contextSeedParts, nextMsgId, persistUnwrittenChatMessages, rowsToMsgs, scheduleChatMessageWrites } from '@renderer/features/agent/store/chatRows'
import { appendThoughtMsg, systemNoteMsg, toolNoteMsg } from '@renderer/features/agent/store/messageOps'
import { logger } from '@renderer/lib/logger'
import { paperPayloadFromItem } from '@renderer/lib/paperPayload'
import { startPdfDownload } from '@renderer/store/pdfDownload'
import { type AgentContextUsage, type AgentModeState, type AgentPermissionRequest, type AgentToolOutput, type ChatSession } from '@shared/types'
import toast from 'react-hot-toast'
import { create } from 'zustand'

/**
 * @description 搜索结果卡片状态（入库链路：待入库 → 入库中 → 已入库 / 已在库）。
 */
export interface ChatCardState { state: 'adding' | 'added' | 'exists', paperId?: string }

/**
 * @description 搜索结果卡片的数据字段（MCP search_papers 工具输出的稳定子集）。
 */
export interface ChatCardItem {
  title: string
  authors: string[]
  year: number | null
  venue: string | null
  abstract: string
  doi: string | null
  arxivId: string | null
  pmid: string | null
  citedBy: number | null
  url: string | null
}

interface ChatConv {
  agentId: string
  /** 原生 ACP 会话 id；null=尚未打开或已随离开聊天页弃置 */
  acpSessionId: string | null
  /** 本次挂载是否已完成打开流程（含失败；失败走 connectError 重试） */
  opened: boolean
  configOptions: AgentConfigOption[]
  modes: AgentModeState | null
  contextUsage: AgentContextUsage | null
  permissionRequests: AgentPermissionRequest[]
  msgs: AgentMsg[]
  busy: boolean
  connecting: boolean
  connectError: string | null
  /** 原生上下文重建（打开时引擎无法恢复，库内消息照常展示） */
  contextRebuilt: boolean
  contextSeedPending: boolean
  /** 内存消息与库内不一致（需在终态/挂载结束落库） */
  dirty: boolean
}

interface ChatStore {
  sessions: ChatSession[]
  sessionsLoaded: boolean
  convs: Record<string, ChatConv>
  activeId: string | null
  /** 全局单飞：正在生成的 chatId（null=空闲；其余会话输入禁用） */
  generatingId: string | null
  sidebarOpen: boolean
  /** 搜索结果卡片入库态（key = `${msgId}:${idx}`） */
  cardStates: Record<string, ChatCardState>

  setSidebarOpen: (v: boolean) => void
  loadSessions: () => Promise<void>
  /** 选中会话：懒加载消息 + 打开 ACP 会话（含能力协商恢复） */
  selectSession: (chatId: string) => Promise<void>
  createSession: (agentId: string) => Promise<void>
  renameSession: (id: string, title: string) => Promise<void>
  /** 空会话原地换绑 agent（一条消息未发时允许，开聊后锁定）；同步更新会话清单与内存 conv */
  setAgent: (chatId: string, agentId: string) => Promise<void>
  deleteSession: (id: string) => Promise<void>
  send: (chatId: string, args: { text: string, refs?: ChatAttachDraft[] }) => Promise<boolean>
  cancel: (chatId: string) => Promise<void>
  setConfigOption: (chatId: string, configId: string, value: string | boolean) => Promise<boolean>
  setMode: (chatId: string, modeId: string) => Promise<void>
  respondToPermission: (chatId: string, requestId: string, optionId: string | null) => Promise<void>
  updateModes: (sessionId: string, modes: AgentModeState | null) => void
  updateConfigOptions: (sessionId: string, configOptions: unknown[]) => void
  updateContextUsage: (sessionId: string, contextUsage: AgentContextUsage) => void
  addPermissionRequest: (request: AgentPermissionRequest) => void
  removePermissionRequest: (sessionId: string, requestId: string) => void
  /** 搜索卡片入库（判重命中转「已在库」；PDF 直链按下载设置跟随） */
  addCard: (chatId: string, key: string, card: ChatCardItem, wantDownload: boolean) => Promise<void>
  /** 离开聊天页：落库脏会话并弃置空闲会话的内存映射（生成中的会话保持注册，事件照常回填） */
  suspendIdle: () => Promise<void>
  /** 流式事件回填（useChatBridge 按 ACP sessionId 路由） */
  appendChunk: (sessionId: string, text: string) => void
  /** agent 内核提示行（非模型输出）独立入列 */
  systemNote: (sessionId: string, text: string) => void
  appendThought: (sessionId: string, text: string) => void
  toolNote: (sessionId: string, title: string, status: string, toolCallId?: string, output?: AgentToolOutput[]) => void
  finish: (sessionId: string, stopReason?: string) => void
  fail: (sessionId: string, message: string) => void
}

function convOf(get: () => ChatStore, chatId: string, agentId = ''): ChatConv {
  return (
    get().convs[chatId] ?? {
      agentId,
      acpSessionId: null,
      opened: false,
      configOptions: [],
      modes: null,
      contextUsage: null,
      permissionRequests: [],
      msgs: [],
      busy: false,
      connecting: false,
      connectError: null,
      contextRebuilt: false,
      contextSeedPending: false,
      dirty: false,
    }
  )
}

function patchConv(get: () => ChatStore, set: (p: Partial<ChatStore>) => void, chatId: string, patch: Partial<ChatConv>): void {
  set({
    convs: {
      ...get().convs,
      [chatId]: {
        ...convOf(get, chatId),
        ...patch,
      },
    },
  })
}

/**
 * @description 按 ACP sessionId 反查 chatId（流式事件路由）。
 */
function chatIdOfSession(get: () => ChatStore, sessionId: string): string | null {
  for (const [id, c] of Object.entries(get().convs)) {
    if (c.acpSessionId === sessionId)
      return id
  }
  return null
}

/**
 * @description 排空逐条消息写入并保存尚未持久化的流式消息。
 */
async function persist(get: () => ChatStore, set: (p: Partial<ChatStore>) => void, chatId: string): Promise<boolean> {
  const conv = get().convs[chatId]
  if (!conv)
    return false
  try {
    await persistUnwrittenChatMessages(chatId, conv.msgs)
    patchConv(get, set, chatId, { dirty: false })
    return true
  }
  catch (e) {
    logger().warn('[chat] 消息落库失败:', e instanceof Error
      ? e.message
      : String(e))
    return false
  }
}

/**
 * @description 全局聊天页状态（会话列表、单飞生成、终态落库与卡片入库）。
 */
export const useChatStore = create<ChatStore>((set, get) => ({
  sessions: [],
  sessionsLoaded: false,
  convs: {},
  activeId: null,
  generatingId: null,
  sidebarOpen: true,
  cardStates: {},

  setSidebarOpen: (v) => {
    set({ sidebarOpen: v })
    try {
      localStorage.setItem('pb:chatSidebarOpen', v ? '1' : '0')
    }
    catch {
      /* 存储不可用时仅保留会话内状态 */
    }
  },

  loadSessions: async () => {
    try {
      const rows = (await window.api.chatSessionList())
      // 全局页只列全局会话（paperId 为空）；论文绑定会话在阅读窗面板内管理
      const sessions = rows.filter(s => s.paperId == null)
      set({ sessions, sessionsLoaded: true })
      try {
        const v = localStorage.getItem('pb:chatSidebarOpen')
        if (v != null)
          set({ sidebarOpen: v === '1' })
      }
      catch {
        /* 存储不可用保持默认展开 */
      }
    }
    catch (error) {
      logger().warn('[chat] 会话清单加载失败:', error instanceof Error
        ? error.message
        : String(error))
      set({ sessionsLoaded: true })
    }
  },

  selectSession: async (chatId) => {
    set({ activeId: chatId })
    const session = get().sessions.find(s => s.id === chatId)
    if (!session)
      return
    const conv = get().convs[chatId]
    if (conv?.opened)
      return
    // 首次选中：拉库内消息，再打开 ACP 会话（能力协商恢复或新建）
    let msgs: AgentMsg[] = []
    if (!conv) {
      try {
        msgs = rowsToMsgs((await window.api.chatMessagesList(chatId)))
      }
      catch (e) {
        logger().warn('[chat] 消息加载失败:', e instanceof Error
          ? e.message
          : String(e))
      }
    }
    patchConv(get, set, chatId, {
      agentId: session.agentId,
      connecting: true,
      connectError: null,
      ...(conv
        ? {}
        : { msgs }),
    })
    try {
      const r = (await window.api.agentChatOpen(session.agentId, chatId))
      patchConv(get, set, chatId, {
        acpSessionId: r.sessionId,
        configOptions: r.configOptions as AgentConfigOption[],
        modes: r.modes,
        contextUsage: r.resumed
          ? get().convs[chatId]?.contextUsage ?? null
          : null,
        permissionRequests: r.pendingPermissions,
        opened: true,
        connecting: false,
        contextRebuilt: r.contextSeedPending,
        contextSeedPending: r.contextSeedPending,
      })
    }
    catch (e) {
      patchConv(get, set, chatId, {
        opened: true,
        connecting: false,
        connectError: e instanceof Error
          ? e.message
          : String(e),
      })
    }
  },

  createSession: async (agentId) => {
    try {
      const row = (await window.api.chatSessionCreate(agentId))
      set({
        sessions: [
          row,
          ...get().sessions,
        ],
      })
      await get().selectSession(row.id)
    }
    catch (e) {
      toast.error(e instanceof Error
        ? e.message
        : String(e))
    }
  },

  renameSession: async (id, title) => {
    const trimmed = title.trim()
    if (!trimmed)
      return
    try {
      const row = (await window.api.chatSessionRename(id, trimmed))
      set({
        sessions: get().sessions.map(s => (s.id === id
          ? row
          : s)),
      })
    }
    catch (e) {
      toast.error(e instanceof Error
        ? e.message
        : String(e))
    }
  },

  setAgent: async (chatId, agentId) => {
    const conv = get().convs[chatId]
    if (conv && conv.msgs.length > 0) {
      toast.error('会话已开始，不能更换 agent')
      return
    }
    try {
      const row = (await window.api.chatSessionSetAgent(chatId, agentId))
      set({
        sessions: get().sessions.map(s => (s.id === chatId
          ? row
          : s)),
      })
      // 弃置旧 agent 的内存会话：下次 prompt 以新 agent 重开（空会话无上下文可保留）
      patchConv(get, set, chatId, {
        agentId,
        opened: false,
        acpSessionId: null,
        configOptions: [],
        modes: null,
        contextUsage: null,
        permissionRequests: [],
        connecting: false,
        connectError: null,
        contextRebuilt: false,
        contextSeedPending: false,
      })
      await get().selectSession(chatId)
    }
    catch (e) {
      toast.error(e instanceof Error
        ? e.message
        : String(e))
    }
  },

  deleteSession: async (id) => {
    try {
      await window.api.chatSessionDelete(id)
      const convs = {
        ...get().convs,
      }
      delete convs[id]
      const sessions = get().sessions.filter(s => s.id !== id)
      set({
        sessions,
        convs,
        activeId: get().activeId === id
          ? null
          : get().activeId,
        generatingId: get().generatingId === id
          ? null
          : get().generatingId,
      })
    }
    catch (e) {
      toast.error(e instanceof Error
        ? e.message
        : String(e))
    }
  },

  send: async (chatId, { text, refs }) => {
    const composed = composeRefs(text, refs ?? [])
    const trimmed = composed.text
    if (!trimmed)
      return false
    const conv = convOf(get, chatId)
    if (conv.busy)
      return false
    const gen = get().generatingId
    if (gen != null && gen !== chatId)
      return false // 全局单飞：其他会话生成中
    const userMessage: AgentMsg = {
      id: nextMsgId(),
      role: 'user',
      text: trimmed,
      at: Date.now(),
      inputParts: composed.parts,
    }
    patchConv(get, set, chatId, {
      msgs: [
        ...conv.msgs,
        userMessage,
      ],
      busy: true,
      dirty: true,
    })
    set({ generatingId: chatId })
    let promptAttempted = false
    try {
      await persistUnwrittenChatMessages(chatId, conv.msgs)
      await appendChatMessage(chatId, userMessage, conv.msgs.length)
      let acp = get().convs[chatId]?.acpSessionId
      if (!acp) {
        patchConv(get, set, chatId, { connecting: true, connectError: null })
        const session = get().sessions.find(s => s.id === chatId)
        const r = (await window.api.agentChatOpen(session?.agentId ?? conv.agentId, chatId))
        acp = r.sessionId
        patchConv(get, set, chatId, {
          acpSessionId: acp,
          configOptions: r.configOptions as AgentConfigOption[],
          modes: r.modes,
          permissionRequests: r.pendingPermissions,
          connecting: false,
          contextRebuilt: r.contextSeedPending,
          contextSeedPending: r.contextSeedPending,
        })
      }
      const current = get().convs[chatId]
      const promptParts = current.contextSeedPending
        ? contextSeedParts(current.msgs.slice(0, -1), composed.parts)
        : composed.parts
      promptAttempted = true
      if (current.contextSeedPending) {
        patchConv(get, set, chatId, {
          contextSeedPending: false,
          contextRebuilt: true,
        })
      }
      await window.api.agentPrompt(acp, promptParts)
      if (current.contextSeedPending) {
        patchConv(get, set, chatId, {
          contextSeedPending: false,
          contextRebuilt: true,
        })
      }
      return true
    }
    catch (e) {
      const cur = convOf(get, chatId)
      patchConv(get, set, chatId, {
        busy: false,
        connecting: false,
        ...(promptAttempted
          ? {
              acpSessionId: null,
              opened: false,
              contextSeedPending: true,
              contextRebuilt: true,
            }
          : {}),
        msgs: [
          ...cur.msgs,
          {
            id: nextMsgId(),
            role: 'error',
            text: e instanceof Error
              ? e.message
              : String(e),
            at: Date.now(),
          },
        ],
        dirty: true,
      })
      if (get().generatingId === chatId)
        set({ generatingId: null })
      void persist(get, set, chatId)
      return false
    }
  },

  cancel: async (chatId) => {
    const conv = get().convs[chatId]
    if (!conv?.acpSessionId)
      return
    try {
      await window.api.agentCancel(conv.acpSessionId)
    }
    catch (e) {
      // 取消失败不静默：主进程结算随 done 事件兜底，这里只记日志
      logger().warn('[chat] 取消失败:', e instanceof Error
        ? e.message
        : String(e))
    }
  },

  setConfigOption: async (chatId, configId, value) => {
    const conv = get().convs[chatId]
    if (!conv?.acpSessionId)
      return false
    try {
      const r = (await window.api.agentSetConfigOption(conv.acpSessionId, configId, value))
      patchConv(get, set, chatId, { configOptions: r.configOptions as AgentConfigOption[] })
      return true
    }
    catch (e) {
      logger().warn('[chat] 会话配置更新失败:', e instanceof Error
        ? e.message
        : String(e))
      toast.error(e instanceof Error
        ? e.message
        : String(e))
      return false
    }
  },

  setMode: async (chatId, modeId) => {
    const conv = get().convs[chatId]
    if (!conv?.acpSessionId)
      return
    try {
      const result = await window.api.agentSetMode(conv.acpSessionId, modeId)
      if (result.modes)
        patchConv(get, set, chatId, { modes: result.modes })
    }
    catch (e) {
      logger().warn('[chat] 模式切换失败:', e instanceof Error
        ? e.message
        : String(e))
      toast.error(e instanceof Error
        ? e.message
        : String(e))
    }
  },

  respondToPermission: async (chatId, requestId, optionId) => {
    try {
      const result = await window.api.agentPermissionResolve(requestId, optionId)
      if (!result.ok)
        throw new Error('该权限请求已结束')
      const conv = get().convs[chatId]
      if (conv) {
        patchConv(get, set, chatId, {
          permissionRequests: conv.permissionRequests.filter(request => request.requestId !== requestId),
        })
      }
    }
    catch (e) {
      logger().warn('[chat] 权限选择回传失败:', e instanceof Error
        ? e.message
        : String(e))
      toast.error(e instanceof Error
        ? e.message
        : String(e))
      throw e
    }
  },

  updateModes: (sessionId, modes) => {
    const chatId = chatIdOfSession(get, sessionId)
    if (chatId)
      patchConv(get, set, chatId, { modes })
  },

  updateConfigOptions: (sessionId, configOptions) => {
    const chatId = chatIdOfSession(get, sessionId)
    if (chatId)
      patchConv(get, set, chatId, { configOptions: configOptions as AgentConfigOption[] })
  },

  updateContextUsage: (sessionId, contextUsage) => {
    const chatId = chatIdOfSession(get, sessionId)
    if (chatId)
      patchConv(get, set, chatId, { contextUsage })
  },

  addPermissionRequest: (request) => {
    const chatId = chatIdOfSession(get, request.sessionId)
    if (!chatId)
      return
    const conv = convOf(get, chatId)
    if (conv.permissionRequests.some(item => item.requestId === request.requestId))
      return
    patchConv(get, set, chatId, {
      permissionRequests: [...conv.permissionRequests, request],
    })
  },

  removePermissionRequest: (sessionId, requestId) => {
    const chatId = chatIdOfSession(get, sessionId)
    if (!chatId)
      return
    const conv = convOf(get, chatId)
    patchConv(get, set, chatId, {
      permissionRequests: conv.permissionRequests.filter(request => request.requestId !== requestId),
    })
  },

  addCard: async (chatId, key, card, wantDownload) => {
    const cur = get().cardStates[key]
    if (cur && cur.state !== 'exists')
      return
    set({
      cardStates: {
        ...get().cardStates,
        [key]: { state: 'adding' },
      },
    })
    try {
      const res = (await window.api.addPaper(
        paperPayloadFromItem({ ...card }),
      ))
      if (res.duplicate) {
        set({
          cardStates: {
            ...get().cardStates,
            [key]: { state: 'exists', paperId: res.paperId },
          },
        })
        return
      }
      if (res.error) {
        // 真错误（非判重）不标已入库，恢复卡片可重试态并提示原因
        const { [key]: _failed, ...rest } = get().cardStates
        set({ cardStates: rest })
        toast.error(res.error)
        return
      }
      set({
        cardStates: {
          ...get().cardStates,
          [key]: { state: 'added', paperId: res.paper?.id },
        },
      })
      toast.success('已加入论文库')
      // PDF 直链按「网页入库下载」设置跟随（仅 arXiv 条目有稳定直链）：走统一入口，Rail 可见可取消
      if (wantDownload && card.arxivId) {
        void startPdfDownload({ paperId: res.paper!.id, arxivId: card.arxivId }).then((r) => {
          if (r.status === 'failed')
            toast.error(`PDF 下载失败：${r.message}`)
        })
      }
    }
    catch (e) {
      // 请求异常同样恢复可重试态：只有判重命中才应以「已在库」收尾
      const { [key]: _failed, ...rest } = get().cardStates
      set({ cardStates: rest })
      toast.error(e instanceof Error
        ? e.message
        : String(e))
    }
  },

  suspendIdle: async () => {
    const { convs, generatingId } = get()
    const jobs: Array<Promise<unknown>> = []
    for (const [chatId, c] of Object.entries(convs)) {
      if (!c.opened)
        continue
      if (c.dirty)
        jobs.push(persist(get, set, chatId))
      if (generatingId === chatId)
        continue // 生成中会话保持注册，流式回填继续
      jobs.push(window.api.agentChatClose(chatId).catch(() => null))
    }
    await Promise.all(jobs)
    // 被弃置的会话标记未打开：重进聊天页按能力协商恢复
    const next = {
      ...get().convs,
    }
    for (const [chatId, c] of Object.entries(next)) {
      if (c.opened && generatingId !== chatId) {
        next[chatId] = {
          ...c,
          opened: false,
          acpSessionId: null,
          busy: false,
          connecting: false,
        }
      }
    }
    set({ convs: next })
    if (generatingId == null)
      set({ activeId: null })
  },

  appendChunk: (sessionId, text) => {
    if (!text)
      return
    const chatId = chatIdOfSession(get, sessionId)
    if (!chatId)
      return
    const conv = convOf(get, chatId)
    const msgs = [...conv.msgs]
    const last = msgs[msgs.length - 1]
    if (last && last.role === 'assistant') {
      msgs[msgs.length - 1] = { ...last, text: last.text + text, incomplete: true }
    }
    else {
      // 思考→正文转段：结算此前悬挂的思考时长，完成态显示「思考了 N 秒」
      const prev = msgs[msgs.length - 1]
      if (prev && prev.role === 'thought' && prev.startedAt != null && prev.dur == null) {
        msgs[msgs.length - 1] = { ...prev, dur: Date.now() - prev.startedAt, incomplete: false }
      }
      msgs.push({
        id: nextMsgId(),
        role: 'assistant',
        text,
        at: Date.now(),
        incomplete: true,
      })
    }
    patchConv(get, set, chatId, { msgs, dirty: true })
    scheduleChatMessageWrites(chatId, msgs)
  },

  appendThought: (sessionId, text) => {
    if (!text || !text.trim())
      return
    const chatId = chatIdOfSession(get, sessionId)
    if (!chatId)
      return
    const conv = convOf(get, chatId)
    const msgs = appendThoughtMsg(conv.msgs, text)
    patchConv(get, set, chatId, {
      msgs,
      dirty: true,
    })
    scheduleChatMessageWrites(chatId, msgs)
  },

  systemNote: (sessionId, text) => {
    const chatId = chatIdOfSession(get, sessionId)
    if (!chatId)
      return
    const conv = convOf(get, chatId)
    const msgs = systemNoteMsg(conv.msgs, text)
    patchConv(get, set, chatId, {
      msgs,
      dirty: true,
    })
    scheduleChatMessageWrites(chatId, msgs)
  },

  toolNote: (sessionId, title, status, toolCallId, output) => {
    const chatId = chatIdOfSession(get, sessionId)
    if (!chatId)
      return
    const conv = convOf(get, chatId)
    const msgs = toolNoteMsg(conv.msgs, title, status, toolCallId, output)
    patchConv(get, set, chatId, {
      msgs,
      dirty: true,
    })
    scheduleChatMessageWrites(chatId, msgs)
  },

  finish: (sessionId, stopReason) => {
    const chatId = chatIdOfSession(get, sessionId)
    if (!chatId)
      return
    const conv = convOf(get, chatId)
    const msgs = [...conv.msgs]
    const responseIncomplete = stopReason === 'cancelled'
    const last = msgs[msgs.length - 1]
    if (last && last.role === 'thought' && last.startedAt != null && last.dur == null) {
      msgs[msgs.length - 1] = { ...last, dur: Date.now() - last.startedAt, incomplete: responseIncomplete }
    }
    const assistantIndex = msgs.findLastIndex(message => message.role === 'assistant' && message.incomplete)
    if (assistantIndex >= 0) {
      msgs[assistantIndex] = { ...msgs[assistantIndex], incomplete: responseIncomplete }
    }
    patchConv(get, set, chatId, {
      msgs,
      busy: false,
      dirty: true,
      permissionRequests: [],
    })
    scheduleChatMessageWrites(chatId, msgs)
    if (get().generatingId === chatId)
      set({ generatingId: null })
    const userSeq = msgs.findLastIndex(message => message.role === 'user')
    void persist(get, set, chatId).then(async (saved) => {
      if (!saved || userSeq < 0)
        return
      try {
        const result = await window.api.chatMessagesCompleteTurn(chatId, userSeq)
        if (result.ok)
          patchConv(get, set, chatId, { contextSeedPending: false })
      }
      catch (error) {
        logger().warn('[chat] 回合恢复状态确认失败:', error instanceof Error
          ? error.message
          : String(error))
      }
    })
  },

  fail: (sessionId, message) => {
    const chatId = chatIdOfSession(get, sessionId)
    if (!chatId)
      return
    const conv = convOf(get, chatId)
    const msgs = [
      ...conv.msgs,
      {
        id: nextMsgId(),
        role: 'error' as const,
        text: message,
        at: Date.now(),
      },
    ]
    patchConv(get, set, chatId, {
      busy: false,
      permissionRequests: [],
      msgs,
      dirty: true,
    })
    scheduleChatMessageWrites(chatId, msgs)
    if (get().generatingId === chatId)
      set({ generatingId: null })
    void persist(get, set, chatId)
  },
}))
