/**
 * @description agent 面板会话级状态（阅读窗各标签 / 独立聊天窗各自一份实例）：会话改 chatId 键（chats.sqlite 行），
 * 消息流按稳定顺序增量落库；重开面板自动恢复最近会话并按能力协商恢复原生上下文。
 * 标签关闭 = 内存会话弃置（历史在库）；停靠 ↔ 独立窗的快照迁移链不变（承载键仍为 docKey）。
 */

import { type AgentPreset, DEFAULT_AGENT_PRESETS, presetsOf } from '@renderer/features/agent/lib/presets'
import { appendChatMessage, contextSeedParts, nextMsgId, persistUnwrittenChatMessages, rowsToMsgs, scheduleChatMessageWrites } from '@renderer/features/agent/store/chatRows'
import { appendThoughtMsg, systemNoteMsg, toolNoteMsg } from '@renderer/features/agent/store/messageOps'
import { logger } from '@renderer/lib/logger'
import { type AgentContextUsage, type AgentModeState, type AgentPermissionRequest, type AgentToolOutput, type ChatSession, type PromptPart } from '@shared/types'
import toast from 'react-hot-toast'
import { create } from 'zustand'

export type AgentMsgRole = 'user' | 'assistant' | 'thought' | 'tool' | 'error' | 'system'

export interface AgentMsg {
  id: number
  role: AgentMsgRole
  text: string
  /** 创建时间戳（过程块计时用） */
  at?: number
  /** 思考消息专用：开始时间戳（结算时长用） */
  startedAt?: number
  /** 思考消息专用：思考耗时毫秒（轮次结束结算） */
  dur?: number
  /** 工具消息专用：ACP toolCallId（同一次工具调用的「进行中/完成」靠它归并成一行） */
  toolCallId?: string
  /** 工具消息专用：规范化后的工具输出块（完成时随事件到达；面板展开行展示） */
  output?: AgentToolOutput[]
  /** 用户消息发送时的原始文本与图片块，用于历史展示和上下文重建。 */
  inputParts?: PromptPart[]
  /** 回复或工具仍未完成时为 true。 */
  incomplete?: boolean
}

export interface AgentAvailability {
  id: string
  name: string
  available: boolean
  source?: string
  reason?: string
}

/**
 * @description 会话配置选项（主进程透传的 ACP SessionConfigOption：select/boolean 两变体）。
 */
export interface AgentConfigOption {
  id: string
  name: string
  type: 'select' | 'boolean'
  category?: string
  currentValue: string | boolean
  /**
   * @description 可选项。两种形态并存：扁平项 `{ value, name }`；分组项 `{ group, name, options: [...] }`。
   *              （dsh 的 model 下拉按供应商分组，组内才是可选模型）。
   */
  options?: Array<{
    value?: string
    name: string
    group?: string
    options?: Array<{ value: string, name: string, description?: string }>
  }>
}

/**
 * @description 单条批注调用记录（调试快照导出用：agent-annotate-request 的请求载荷 + 落库结果）。
 */
export interface AnnCall {
  page: number
  /** 句子锚点 id（单句 p3s2 或同页区间） */
  anchorId?: string
  /** 句中要标注的关键词/短语原文（高亮只覆盖它） */
  keyword?: string
  comment?: string
  kind?: string
  color?: string
  status: 'ok' | 'fail'
  reason?: string
  annotationId?: string
}

interface Conv {
  /** chats.sqlite 会话行 id（本 store 的会话主键） */
  chatId: string
  /** 承载键 `paperId::fileName`（快照迁移 / 独立窗映射用；批注路由经 paperId+fileName） */
  docKey: string
  agentId: string
  acpSessionId: string | null
  /** 本次挂载是否已完成打开流程（含失败；失败走 connectError 重试） */
  opened: boolean
  configOptions: AgentConfigOption[]
  modes: AgentModeState | null
  contextUsage: AgentContextUsage | null
  permissionRequests: AgentPermissionRequest[]
  msgs: AgentMsg[]
  /** 本轮累计的批注调用记录（调试快照导出用） */
  annCalls: AnnCall[]
  busy: boolean
  /** 正在建立会话（连接 agent）；用于面板显示「连接中…」 */
  connecting: boolean
  /** 建立会话失败的原因；非空时面板显示「连接失败」并可点击重试 */
  connectError: string | null
  /** 原生上下文重建（打开时引擎无法恢复，库内消息照常展示） */
  contextRebuilt: boolean
  contextSeedPending: boolean
  /** 内存消息与库内不一致（终态落库用） */
  dirty: boolean
}

const permissionInbox = new Map<string, AgentPermissionRequest[]>()

/**
 * @description 停靠面板 ↔ 独立聊天窗迁移的会话快照（conv 全量 + 全文锚点页文本 + 输入卡引用草稿
 *   与待追加引用块；承载键 docKey 在快照外层）。
 */
export interface ChatSnapshot {
  conv: Conv
  pages: string[]
  /** 尚未发送的输入文字。 */
  inputText: string
  /** 输入卡引用 chip（含 base64 截图；发送后为空数组） */
  attachDrafts: ChatAttachDraft[]
  /** 待追加进输入卡的引用块（无则 null） */
  citation: { seq: number, text: string } | null
}

/**
 * @description 输入卡引用 chip（「添加到聊天」插入的区域截图草稿；发送时转为占位标注与图片块）。
 */
export interface ChatAttachDraft {
  id: string
  /** 引用来源类型。 */
  kind: 'formula' | 'figure' | 'table' | 'image'
  /** 输入框引用 chip 展示标签。 */
  label: string
  /** 区域截图（取图就绪后填充；loading/failed 为空） */
  image?: { data: string, mimeType: string } | null
  /** 图片取图状态 */
  status: 'loading' | 'ready' | 'failed'
}

let attachSeq = 0
let citeSeq = 0

/**
 * @description 把输入文本与就绪的引用图片合成聊天文本和 ACP 内容块。
 * @param text 聊天输入文本。
 * @param refs 输入框中的引用草稿。
 * @returns 用于消息记录的文本与发送给 agent 的内容块。
 * @remarks 未就绪的引用不会进入本轮消息。
 */
export function composeRefs(
  text: string,
  refs: ChatAttachDraft[],
): { text: string, parts: PromptPart[] } {
  const blocks: string[] = []
  const images: Array<{ data: string, mimeType: string }> = []
  for (const r of refs) {
    if (r.status !== 'ready')
      continue
    blocks.push(`[${r.label}]`)
    if (r.image)
      images.push({ data: r.image.data, mimeType: r.image.mimeType })
  }
  const body = text.trim()
  const tail = blocks.length
    ? `\n\n${blocks.join('\n\n')}`
    : ''
  const full = `${body}${tail}`.trim()
  const parts: PromptPart[] = []
  if (full)
    parts.push({ type: 'text', text: full })
  for (const img of images) parts.push({ type: 'image', data: img.data, mimeType: img.mimeType })
  return { text: full, parts }
}

export interface AgentStore {
  panelOpen: boolean
  agents: AgentAvailability[]
  agentsLoaded: boolean
  /** agent 启用态（settings.agentConfig；开面板时刷新） */
  agentConf: Record<string, { enabled?: boolean, engineDir?: string }>
  /** 预置消息（settings.agentPresets 读侧校验后；空数组=用户已清空，面板不显示快捷指令） */
  presets: AgentPreset[]
  /** 会话流（键 = chats.sqlite 行 id） */
  convs: Record<string, Conv>
  /** 每个文档当前激活的会话（承载键 docKey → chatId；面板/独立窗据此取 conv） */
  activeByDoc: Record<string, string>
  /** 当前聊天已弹出到独立窗的文档键（停靠面板据此收起、开关按钮据此改语义） */
  undockedDocs: Record<string, true>
  /** 输入卡引用 chip（承载键 docKey → 草稿列表；「添加到聊天」插入，发送后由调用方清空） */
  attachDrafts: Record<string, ChatAttachDraft[]>
  /** 待追加进输入卡的引用块（选区「添加到聊天」；承载键 docKey → 最新一条，消费后由面板清除） */
  inputCitation: Record<string, { seq: number, text: string }>
  /** 各文档输入卡中尚未发送的文字。 */
  inputText: Record<string, string>
  setInputText: (docKey: string, text: string) => void
  setPanelOpen: (v: boolean) => void
  setUndocked: (docKey: string, v: boolean) => void
  /** 追加一条引用 chip（新 id 由本方法生成）。 */
  pushAttachDraft: (docKey: string, draft: Omit<ChatAttachDraft, 'id'>) => string
  /** 更新某条引用 chip（取图回填/失败标记）。 */
  patchAttachDraft: (docKey: string, id: string, patch: Partial<ChatAttachDraft>) => void
  /** 移除单条引用 chip。 */
  removeAttachDraft: (docKey: string, id: string) => void
  /** 清空该文档的引用 chip（发送完成/切换会话）。 */
  clearAttachDrafts: (docKey: string) => void
  /** 选区「添加到聊天」：markdown 引用块排队待输入卡追加（消费后清空）。 */
  appendInputCitation: (docKey: string, text: string) => void
  /** 消费该文档的待追加引用块（面板取走后清空）。 */
  consumeInputCitation: (docKey: string) => void
  /** 导出会话快照供独立聊天窗迁移（pages 由调用方从锚点缓存提供） */
  exportSnapshot: (docKey: string, pages: string[]) => ChatSnapshot | null
  /** 导入会话快照（独立聊天窗接收/面板收回时恢复）；msgs id 全量重映射避免跨窗 seq 撞号 */
  importSnapshot: (docKey: string, snap: ChatSnapshot) => void
  loadAgents: () => Promise<void>
  loadAgentConf: () => Promise<void>
  /** 新建论文会话并激活：建 chats 行 → 写 conv → 打开（能力协商恢复或新建原生上下文） */
  createSession: (args: {
    docKey: string
    agentId: string
    paperId: string
    fileName: string
    pagesProvider?: () => Promise<string[]>
  }) => Promise<string>
  /** 激活既有会话：懒加载库内消息 + 打开（无 conv 时建） */
  selectSession: (
    docKey: string,
    chatId: string,
    args?: { pagesProvider?: () => Promise<string[]> },
  ) => Promise<void>
  /** 刷新 ACP 会话状态，用于聊天承载窗迁移后恢复待处理权限请求。 */
  refreshSessionState: (chatId: string, pages?: string[]) => Promise<void>
  /** 删除会话后清理本地映射（清单刷新由面板向库重查） */
  forgetConv: (chatId: string) => void
  /**
   * 发送用户消息（确保会话已打开；论文会话按 pagesProvider 懒取锚点页文本；refs 为引用 chip，合成为引文块与图片块）。
   *  @returns 发送是否成功（失败已追加 error 消息；调用方可据此保留引用草稿）
   */
  send: (chatId: string, args: { text: string, refs?: ChatAttachDraft[], pagesProvider?: () => Promise<string[]> }) => Promise<boolean>
  cancel: (chatId: string) => Promise<void>
  /** 更新会话配置选项，成功后回写配置并返回 true。 */
  setConfigOption: (chatId: string, configId: string, value: string | boolean) => Promise<boolean>
  /** 切换 Agent 提供的原生 ACP v1 会话模式。 */
  setMode: (chatId: string, modeId: string) => Promise<void>
  /** 将用户选择的权限选项回传 ACP。 */
  respondToPermission: (chatId: string, requestId: string, optionId: string | null) => Promise<void>
  /** 更新会话的 Agent 模式。 */
  updateModes: (sessionId: string, modes: AgentModeState | null) => void
  /** 更新 Agent 提供的会话配置选项。 */
  updateConfigOptions: (sessionId: string, configOptions: unknown[]) => void
  /** 更新 Agent 提供的会话上下文用量。 */
  updateContextUsage: (sessionId: string, contextUsage: AgentContextUsage) => void
  /** 接收待授权的 Agent 操作。 */
  addPermissionRequest: (request: AgentPermissionRequest) => void
  /** 移除已结算的权限请求。 */
  removePermissionRequest: (sessionId: string, requestId: string) => void
  /** 流式事件回填（useAgentBridge 按 acpSessionId 路由到这里） */
  appendChunk: (sessionId: string, text: string) => void
  /** agent 内核提示行（非模型输出）独立入列 */
  systemNote: (sessionId: string, text: string) => void
  /** 思考流：追加到末尾的思考消息（无则新建），UI 渲染为折叠块 */
  appendThought: (sessionId: string, text: string) => void
  toolNote: (sessionId: string, title: string, status: string, toolCallId?: string, output?: AgentToolOutput[]) => void
  /** 记录一条批注调用（useAgentBridge 落库/失败时回填，供调试快照导出） */
  recordAnnotation: (sessionId: string, rec: AnnCall) => void
  finish: (sessionId: string, stopReason?: string) => void
  fail: (sessionId: string, message: string) => void
}

function convOf(get: () => AgentStore, chatId: string, seed?: Partial<Conv>): Conv {
  return (
    get().convs[chatId] ?? {
      chatId,
      docKey: '',
      agentId: '',
      acpSessionId: null,
      opened: false,
      configOptions: [],
      modes: null,
      contextUsage: null,
      permissionRequests: [],
      msgs: [],
      annCalls: [],
      busy: false,
      connecting: false,
      connectError: null,
      contextRebuilt: false,
      contextSeedPending: false,
      dirty: false,
      ...seed,
    }
  )
}

function patchConv(get: () => AgentStore, set: (p: Partial<AgentStore>) => void, chatId: string, patch: Partial<Conv>): void {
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
 * @description agent 启用态（缺省 = 启用）。
 */
function enabledOf(store: AgentStore, id: string): boolean {
  return store.agentConf[id]?.enabled !== false
}

/**
 * @description 默认 agent：清单顺序中第一个「引擎可用＋已启用」的。
 */
export function defaultAgentIdOf(store: AgentStore): string | null {
  return store.agents.find(a => a.available && enabledOf(store, a.id))?.id ?? null
}

/**
 * @description 排空逐条消息写入并保存尚未持久化的流式消息。
 */
async function persist(get: () => AgentStore, set: (p: Partial<AgentStore>) => void, chatId: string): Promise<boolean> {
  const conv = get().convs[chatId]
  if (!conv)
    return false
  try {
    await persistUnwrittenChatMessages(chatId, conv.msgs)
    patchConv(get, set, chatId, { dirty: false })
    return true
  }
  catch (e) {
    logger().warn('[agent] 消息落库失败:', e instanceof Error
      ? e.message
      : String(e))
    return false
  }
}

/**
 * @description agent 面板状态（清单、会话流、思考态与配置选项）。
 */
export const useAgentStore = create<AgentStore>((set, get) => ({
  panelOpen: false,
  agents: [],
  agentsLoaded: false,
  agentConf: {},
  presets: DEFAULT_AGENT_PRESETS,
  convs: {},
  activeByDoc: {},
  undockedDocs: {},
  attachDrafts: {},
  inputCitation: {},
  inputText: {},

  setInputText: (docKey, text) => {
    const inputText = {
      ...get().inputText,
    }
    if (text)
      inputText[docKey] = text
    else delete inputText[docKey]
    set({ inputText })
  },

  setPanelOpen: (v) => {
    set({ panelOpen: v })
    if (v && !get().agentsLoaded)
      void get().loadAgents()
  },

  setUndocked: (docKey, v) => {
    const next = {
      ...get().undockedDocs,
    }
    if (v)
      next[docKey] = true
    else delete next[docKey]
    set({ undockedDocs: next })
  },

  pushAttachDraft: (docKey, draft) => {
    attachSeq += 1
    const id = `att${attachSeq}`
    const list = get().attachDrafts[docKey] ?? []
    set({
      attachDrafts: {
        ...get().attachDrafts,
        [docKey]: [
          ...list,
          { ...draft, id },
        ],
      },
    })
    return id
  },

  patchAttachDraft: (docKey, id, patch) => {
    const list = get().attachDrafts[docKey]
    if (!list)
      return
    set({
      attachDrafts: {
        ...get().attachDrafts,
        [docKey]: list.map(d => (d.id === id
          ? {
              ...d,
              ...patch,
            }
          : d)),
      },
    })
  },

  removeAttachDraft: (docKey, id) => {
    const list = get().attachDrafts[docKey]
    if (!list)
      return
    const next = list.filter(d => d.id !== id)
    const drafts = {
      ...get().attachDrafts,
    }
    if (next.length)
      drafts[docKey] = next
    else delete drafts[docKey]
    set({ attachDrafts: drafts })
  },

  clearAttachDrafts: (docKey) => {
    if (!get().attachDrafts[docKey])
      return
    const drafts = {
      ...get().attachDrafts,
    }
    delete drafts[docKey]
    set({ attachDrafts: drafts })
  },

  appendInputCitation: (docKey, text) => {
    citeSeq += 1
    set({
      inputCitation: {
        ...get().inputCitation,
        [docKey]: { seq: citeSeq, text },
      },
    })
  },

  consumeInputCitation: (docKey) => {
    if (!get().inputCitation[docKey])
      return
    const next = {
      ...get().inputCitation,
    }
    delete next[docKey]
    set({ inputCitation: next })
  },

  exportSnapshot: (docKey, pages) => {
    const chatId = get().activeByDoc[docKey]
    if (!chatId)
      return null
    const conv = convOf(get, chatId)
    return {
      conv: {
        ...conv,
        msgs: [...conv.msgs],
        annCalls: [...conv.annCalls],
        configOptions: [...conv.configOptions],
        modes: conv.modes
          ? {
              ...conv.modes,
              availableModes: [...conv.modes.availableModes],
            }
          : null,
        permissionRequests: conv.permissionRequests.map(request => ({
          ...request,
          options: [...request.options],
        })),
      },
      pages,
      inputText: get().inputText[docKey] ?? '',
      attachDrafts: (get().attachDrafts[docKey] ?? []).map(d => ({ ...d })),
      citation: get().inputCitation[docKey] ?? null,
    }
  },

  importSnapshot: (docKey, snap) => {
    const chatId = snap.conv.chatId
    if (!chatId)
      return
    const sessionId = snap.conv.acpSessionId
    const queuedPermissions = sessionId
      ? permissionInbox.get(sessionId) ?? []
      : []
    if (sessionId)
      permissionInbox.delete(sessionId)
    const permissions = [
      ...snap.conv.permissionRequests,
      ...queuedPermissions,
    ].filter(
      (request, index, all) => all.findIndex(item => item.requestId === request.requestId) === index,
    )
    const modes = snap.conv.modes
    const configOptions = snap.conv.configOptions
    const drafts: Record<string, ChatAttachDraft[]> = {
      ...get().attachDrafts,
      [docKey]: snap.attachDrafts.map(d => ({ ...d })),
    }
    if (!snap.attachDrafts.length)
      delete drafts[docKey]
    const citations = {
      ...get().inputCitation,
    }
    const inputText = {
      ...get().inputText,
    }
    if (snap.inputText)
      inputText[docKey] = snap.inputText
    else delete inputText[docKey]
    if (snap.citation)
      citations[docKey] = snap.citation
    else delete citations[docKey]
    set({
      convs: {
        ...get().convs,
        [chatId]: {
          ...snap.conv,
          modes,
          configOptions,
          permissionRequests: permissions,
          msgs: snap.conv.msgs.map(m => ({
            ...m,
            id: nextMsgId(),
          })),
        },
      },
      activeByDoc: {
        ...get().activeByDoc,
        [docKey]: chatId,
      },
      attachDrafts: drafts,
      inputCitation: citations,
      inputText,
    })
  },

  loadAgents: async () => {
    try {
      const agents = (await window.api.agentList()) as AgentAvailability[]
      set({ agents, agentsLoaded: true })
    }
    catch (error) {
      logger().warn('[agent] 引擎清单加载失败:', error instanceof Error
        ? error.message
        : String(error))
      set({ agentsLoaded: true })
    }
  },

  loadAgentConf: async () => {
    try {
      const s = (await window.api.getConfig()) as Record<string, unknown>
      set({
        agentConf: (s.agentConfig as AgentStore['agentConf']) ?? {},
        presets: presetsOf(s.agentPresets),
      })
    }
    catch (error) {
      logger().warn('[agent] 配置加载失败（保持原值）:', error instanceof Error
        ? error.message
        : String(error))
    }
  },

  createSession: async ({ docKey, agentId, paperId, fileName, pagesProvider }) => {
    let chatId = ''
    try {
      const row = (await window.api.chatSessionCreate(agentId, paperId, fileName))
      chatId = row.id
    }
    catch (e) {
      logger().warn('[agent] 新建会话失败:', e instanceof Error
        ? e.message
        : String(e))
      return ''
    }
    await get().selectSession(docKey, chatId, { pagesProvider })
    return chatId
  },

  selectSession: async (docKey, chatId, args) => {
    set({
      activeByDoc: {
        ...get().activeByDoc,
        [docKey]: chatId,
      },
    })
    const existing = get().convs[chatId]
    if (existing?.opened)
      return
    let seed: Partial<Conv> | undefined
    if (!existing) {
      const row = (await window.api.chatSessionList().catch(() => [] as ChatSession[])).find(r => r.id === chatId)
      if (!row)
        return
      let msgs: AgentMsg[] = []
      try {
        msgs = rowsToMsgs((await window.api.chatMessagesList(chatId)))
      }
      catch (e) {
        logger().warn('[agent] 消息加载失败:', e instanceof Error
          ? e.message
          : String(e))
      }
      seed = {
        chatId,
        docKey,
        agentId: row.agentId,
        msgs,
      }
    }
    patchConv(get, set, chatId, {
      ...seed,
      docKey,
      connecting: true,
      connectError: null,
    })
    try {
      const conv = get().convs[chatId]
      const pages = args?.pagesProvider
        ? await args.pagesProvider()
        : []
      const r = (await window.api.agentChatOpen(conv.agentId, chatId, pages))
      const queuedPermissions = permissionInbox.get(r.sessionId) ?? []
      const permissionRequests = [
        ...r.pendingPermissions,
        ...queuedPermissions,
      ].filter(
        (request, index, all) => all.findIndex(item => item.requestId === request.requestId) === index,
      )
      patchConv(get, set, chatId, {
        acpSessionId: r.sessionId,
        configOptions: r.configOptions as AgentConfigOption[],
        modes: r.modes,
        contextUsage: r.resumed
          ? get().convs[chatId]?.contextUsage ?? null
          : null,
        permissionRequests,
        opened: true,
        connecting: false,
        contextRebuilt: r.contextSeedPending,
        contextSeedPending: r.contextSeedPending,
      })
      permissionInbox.delete(r.sessionId)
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

  refreshSessionState: async (chatId, pages) => {
    const conv = get().convs[chatId]
    if (!conv)
      return
    try {
      const result = await window.api.agentChatOpen(conv.agentId, chatId, pages)
      const current = get().convs[chatId]
      // 主进程可能已重建会话：采纳新 id，避免渲染层保留过期 id 后所有 prompt 报「会话不存在」
      if (!current)
        return
      const queued = permissionInbox.get(result.sessionId) ?? []
      // 刷新期间可能已收到权限事件，保留此期间更新的状态。
      const permissionRequests = [
        ...(current.permissionRequests !== conv.permissionRequests
          ? current.permissionRequests
          : result.pendingPermissions),
        ...queued,
      ].filter(
        (request, index, all) => all.findIndex(item => item.requestId === request.requestId) === index,
      )
      patchConv(get, set, chatId, {
        acpSessionId: result.sessionId,
        configOptions: current.configOptions !== conv.configOptions
          ? current.configOptions
          : result.configOptions as AgentConfigOption[],
        modes: current.modes !== conv.modes
          ? current.modes
          : result.modes,
        contextUsage: result.resumed ? current.contextUsage : null,
        contextRebuilt: result.contextSeedPending,
        contextSeedPending: result.contextSeedPending,
        permissionRequests,
      })
      permissionInbox.delete(result.sessionId)
    }
    catch (e) {
      logger().warn('[agent] 会话状态刷新失败:', e instanceof Error
        ? e.message
        : String(e))
    }
  },

  forgetConv: (chatId) => {
    const convs = {
      ...get().convs,
    }
    delete convs[chatId]
    const activeByDoc = {
      ...get().activeByDoc,
    }
    for (const [docKey, cid] of Object.entries(activeByDoc)) {
      if (cid === chatId)
        delete activeByDoc[docKey]
    }
    set({ convs, activeByDoc })
  },

  send: async (chatId, { text, refs, pagesProvider }) => {
    const composed = composeRefs(text, refs ?? [])
    const trimmed = composed.text
    if (!trimmed)
      return false
    const conv = convOf(get, chatId)
    if (conv.busy)
      return false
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
    let promptAttempted = false
    try {
      await persistUnwrittenChatMessages(chatId, conv.msgs)
      await appendChatMessage(chatId, userMessage, conv.msgs.length)
      let acp = get().convs[chatId]?.acpSessionId
      if (!acp) {
        patchConv(get, set, chatId, { connecting: true, connectError: null })
        const pages = pagesProvider
          ? await pagesProvider()
          : []
        const cur = get().convs[chatId]
        const r = (await window.api.agentChatOpen(cur.agentId, chatId, pages)) as {
          sessionId: string
          configOptions: unknown[]
          modes: AgentModeState | null
          pendingPermissions: AgentPermissionRequest[]
          contextSeedPending: boolean
        }
        acp = r.sessionId
        patchConv(get, set, chatId, {
          acpSessionId: acp,
          configOptions: r.configOptions as AgentConfigOption[],
          modes: r.modes,
          permissionRequests: r.pendingPermissions,
          opened: true,
          connecting: false,
          contextRebuilt: r.contextSeedPending,
          contextSeedPending: r.contextSeedPending,
        })
        permissionInbox.delete(acp)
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
      scheduleChatMessageWrites(chatId, convOf(get, chatId).msgs)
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
      logger().warn('[agent] 取消失败:', e instanceof Error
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
      logger().warn('[agent] 会话配置更新失败:', e instanceof Error
        ? e.message
        : String(e))
      patchConv(get, set, chatId, {
        msgs: [
          ...convOf(get, chatId).msgs,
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
      void persist(get, set, chatId)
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
      logger().warn('[agent] 模式切换失败:', e instanceof Error
        ? e.message
        : String(e))
      patchConv(get, set, chatId, {
        msgs: [
          ...convOf(get, chatId).msgs,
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
      void persist(get, set, chatId)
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
      logger().warn('[agent] 权限选择回传失败:', e instanceof Error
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
    if (!chatId) {
      const pending = permissionInbox.get(request.sessionId) ?? []
      if (!pending.some(item => item.requestId === request.requestId))
        permissionInbox.set(request.sessionId, [...pending, request])
      return
    }
    const conv = convOf(get, chatId)
    if (conv.permissionRequests.some(item => item.requestId === request.requestId))
      return
    patchConv(get, set, chatId, {
      permissionRequests: [...conv.permissionRequests, request],
    })
  },

  removePermissionRequest: (sessionId, requestId) => {
    const chatId = chatIdOfSession(get, sessionId)
    if (!chatId) {
      const pending = permissionInbox.get(sessionId) ?? []
      const next = pending.filter(request => request.requestId !== requestId)
      if (next.length)
        permissionInbox.set(sessionId, next)
      else permissionInbox.delete(sessionId)
      return
    }
    const conv = convOf(get, chatId)
    patchConv(get, set, chatId, {
      permissionRequests: conv.permissionRequests.filter(request => request.requestId !== requestId),
    })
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

  recordAnnotation: (sessionId, rec) => {
    const chatId = chatIdOfSession(get, sessionId)
    if (!chatId)
      return
    const conv = convOf(get, chatId)
    set({
      convs: {
        ...get().convs,
        [chatId]: {
          ...conv,
          annCalls: [
            ...(conv.annCalls ?? []),
            rec,
          ],
        },
      },
    })
  },

  finish: (sessionId, stopReason) => {
    const chatId = chatIdOfSession(get, sessionId)
    if (!chatId)
      return
    const conv = convOf(get, chatId)
    // 思考与工具调用作为本轮「过程块」保留（面板按轮聚合、默认折叠展示）
    const msgs = [...conv.msgs]
    const responseIncomplete = stopReason === 'cancelled'
    // 结算末条思考的时长（无未结算思考则原样）
    const last = msgs[msgs.length - 1]
    if (last && last.role === 'thought' && last.startedAt != null && last.dur == null) {
      msgs[msgs.length - 1] = { ...last, dur: Date.now() - last.startedAt, incomplete: responseIncomplete }
    }
    const assistantIndex = msgs.findLastIndex(message => message.role === 'assistant' && message.incomplete)
    if (assistantIndex >= 0)
      msgs[assistantIndex] = { ...msgs[assistantIndex], incomplete: responseIncomplete }
    patchConv(get, set, chatId, {
      msgs,
      busy: false,
      dirty: true,
      permissionRequests: [],
    })
    scheduleChatMessageWrites(chatId, msgs)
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
        logger().warn('[agent] 回合恢复状态确认失败:', error instanceof Error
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
    void persist(get, set, chatId)
  },
}))

/**
 * @description 按 ACP sessionId 反查 chatId（流式事件路由）。
 */
function chatIdOfSession(get: () => AgentStore, sessionId: string): string | null {
  for (const [id, c] of Object.entries(get().convs)) {
    if (c.acpSessionId === sessionId)
      return id
  }
  return null
}
