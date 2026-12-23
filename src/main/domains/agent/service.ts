/**
 * @description AgentService：ACP client 服务编排门面。组合探测（probe）、适配器连接池（adapter）、会话表（sessions）、
 * MCP 工具桥（mcpBridge）四个协作类，对外暴露域命令面（见 commands.ts）；
 * 引擎为用户已装（桌面应用内置或 PATH CLI），PaperBrain 永不下载；
 * 适配器按需 spawn、无活动 10 分钟结束适配器进程、崩溃懒恢复；会话历史持久化于独立 chats.sqlite。
 */

import { join } from 'node:path'
import { performance } from 'node:perf_hooks'
import { AdapterPool } from '@main/domains/agent/adapter'
import { McpBridge } from '@main/domains/agent/mcpBridge'
import { ProbeService } from '@main/domains/agent/probe'
import { appendChatMessage, bindAcpSession, cleanupChatMedia, completeChatTurn, createChatSession, deleteChatSession, deletePaperChatSessions, dismissChatRecoveryMarker, ensurePaperChatSession, getChatSession, hasChatMessages, listChatMessages, listChatRecoveryMarkers, listChatSessions, recordChatRecoveryMarker, renameChatSession, saveChatMessages, setAutomaticChatTitle, setChatAgentId, setContextSeedPending, upsertChatMessage } from '@main/domains/agent/repos/chat'
import { sessionKeyOf, SessionStore } from '@main/domains/agent/sessions'
import { type AgentUpdate, type CanvasSource, type ChatDataSources, type FigureImageSource, type FormulaSource, IDLE_KILL_MS, type Session, svcLog } from '@main/domains/agent/types'
import { type Core, type Emitter } from '@main/infra/core'
import { type DbHandle } from '@main/infra/db/client'
import { papers } from '@main/infra/db/drizzle'
import { agentSystemPromptOf } from '@shared/agent/systemPrompt'
import { AGENT_TOOL_GROUPS, toolGroupEnabledOf, toolGroupOf } from '@shared/agent/toolGroups'
import { chatDocKey, paperDocKey } from '@shared/docKey'
import { annColorsOf } from '@shared/lib/annColors'
import { type AgentContextUsage, type AgentModeState, type AgentPermissionRequest, type AgentToolOutput, type ChatMessage, type ChatRecoveryMarker, type ChatSession, type PromptPart } from '@shared/types'

// 域类型统一从这里出口（commands.ts / api 消费方按此 import）
export type { AgentInfo, AgentTestResult, AgentUpdate, AnnotateResolve } from '@main/domains/agent/types'

// codex 内核把会话级警告（恢复会话时模型与录制时不一致）作为 agent_message 塞进对话流，
// 与模型输出共用一条消息通道；警告可能被流式拆块或与正文同块，按缓冲前缀判定后分段转发。
const KERNEL_WARNING_PREFIX = 'Warning: This session was recorded with model '
/** 警告段长度上限:超过视为警告已结束,缓冲整体按警告收尾,防止正文长流被无限吞并。 */
const KERNEL_WARNING_MAX = 2000

/** codex 会话警告流缓冲:sessionId → 尚未定界的缓冲文本与判定结果。 */
interface WarningBuffer {
  text: string
  mode: 'pending' | 'warning'
}

/**
 * @description 会话行 → SessionStore 的 docKey：论文绑定会话 = `paperId::fileName`（批注与页文本工具的绑定键），
 *   全局会话 = `chat::<chatId>`。
 */
function docKeyOf(row: ChatSession): string {
  return row.paperId && row.fileName
    ? paperDocKey(row.paperId, row.fileName)
    : chatDocKey(row.id)
}

/**
 * @description initialize 响应中与本域相关的恢复能力声明。
 */
interface ResumeCapabilities {
  agentCapabilities?: {
    loadSession?: unknown
    promptCapabilities?: { image?: unknown }
    sessionCapabilities?: { resume?: unknown, systemPrompt?: unknown }
  }
  sessionCapabilities?: { resume?: unknown, systemPrompt?: unknown }
}

export class AgentService {
  private probe: ProbeService
  private pool: AdapterPool
  private store: SessionStore
  private bridge: McpBridge
  /** 主库句柄（MCP list_annotations 直查标注表与孤儿会话对账；从 core 派生） */
  private readonly handle: DbHandle
  /** 聊天附件孤儿清理结束后再允许读取或写入图片。 */
  private readonly chatMediaReady: Promise<void>
  /** 串行化图片文件写入、读取与清理，避免清理误删尚未入库的图片。 */
  private chatMediaQueue: Promise<void> = Promise.resolve()
  /** 每次工具调用的标题缓存（按 sessionId::toolCallId）：tool_call_update 常缺 title，用它补全 */
  private toolTitles = new Map<string, string>()
  /** session/load 历史回放抑制表：回放事件与库内持久化消息重复，转发层直接丢弃 */
  private loadingSessions = new Set<string>()
  /** 建立会话期间暂存先于响应到达的标题。 */
  private openingTitles = new Map<string, { count: number, titles: Map<string, string> }>()
  /** codex 会话警告流缓冲：sessionId → 待判定/待定界文本（警告拆块或与正文同块时分段转发） */
  private warningBuffers = new Map<string, WarningBuffer>()
  private pendingText = new Map<string, { update: AgentUpdate, timer: NodeJS.Timeout, docKey: string }>()
  /** 权限请求标识 → 发起请求时的会话窗口路由键。 */
  private permissionDocKeys = new Map<string, string>()
  private idleTimer: NodeJS.Timeout | null = null

  /**
   * @description AgentService 门面：组合探测/适配器池/会话表/工具桥四个协作类。
   * @param emit 主进程事件广播（全部窗口可达）。
   * @param core 存储上下文（主库句柄用于 MCP list_annotations 直查标注表与孤儿会话对账 papers 全集；chat 工具经此读设置双行）。
   * @param chatsHandle chats.sqlite 句柄（会话与消息持久化；存储迁移 checkpoint 经此只读访问）。
   * @param dataDir 存储根（会话 cwd；agent 在 read-only 档不写文件，仅要求目录存在）。
   * @param getSettings settings 读取（色板随会话注入）。
   * @param imageSource 图表图片源（extract 域实现注入；list_images/read_image 取数与缺图自动提取）。
   * @param formulaSource 已保存的公式读取能力（extract 域实现注入；只读，不触发提取）。
   * @param canvas 画布能力（canvas 域实现注入；canvas_* 工具读写画布附件与截图往返）。
   * @param chatData 全局聊天工具的数据能力面（extract 域 PDF 正文 + search 域单源检索，装配层注入）。
   * @param onChatReconciliationTiming 聊天孤儿会话对账耗时回调。
   */
  constructor(
    private emit: Emitter,
    private core: Core,
    readonly chatsHandle: DbHandle,
    private dataDir: string,
    private getSettings: () => Record<string, unknown>,
    imageSource: FigureImageSource,
    formulaSource: FormulaSource,
    canvas: CanvasSource,
    chatData: ChatDataSources,
    onChatReconciliationTiming: (durationMs: number) => void,
  ) {
    this.handle = core.handle
    this.probe = new ProbeService(dataDir, getSettings)
    this.store = new SessionStore()
    this.pool = new AdapterPool(dataDir, id => this.probe.overrideDir(id), {
      onDropAgentSessions: agentId => this.store.dropAgentSessions(agentId),
      onSessionUpdate: (agentId, params) => this.forwardUpdate(agentId, params),
      onPermissionRequest: request => this.forwardPermissionRequest(request),
      onPermissionResolved: (requestId, sessionId) => this.finishPermissionRequest(requestId, sessionId),
      onActivity: () => this.scheduleIdleCheck(),
    })
    this.bridge = new McpBridge(
      {
        resolveSession: (agentId, docKey, chatId) => chatId
          ? this.store.getByKey(sessionKeyOf(agentId, chatDocKey(chatId))) ?? null
          : this.store.bindByDocKey(agentId, docKey),
        emit: (event, payload) => this.emit(event, payload),
        imageSource,
        formulaSource,
        canvas,
        chatData,
        toolEnabled: (tool) => {
          const conf = this.getSettings().agentToolGroups as
            | Record<string, { enabled?: boolean }>
            | undefined
          const g = toolGroupOf(tool)
          return g == null || toolGroupEnabledOf(conf, g)
        },
        core,
      },
      this.handle,
    )
    const chatReconciliationStartedAt = performance.now()
    this.pruneOrphanChats()
    this.chatMediaReady = cleanupChatMedia(this.chatsHandle, dataDir).catch((error: unknown) => {
      svcLog.warn(`聊天图片启动清理失败：${error instanceof Error
        ? error.message
        : String(error)}`)
    })
    onChatReconciliationTiming(performance.now() - chatReconciliationStartedAt)
  }

  /**
   * @description 串行执行涉及聊天图片和消息引用的操作。
   * @param operation 等待启动清理完成后执行的操作。
   * @returns 操作结果。
   */
  private runChatMediaOperation<T>(operation: () => Promise<T>): Promise<T> {
    const current = this.chatMediaQueue.then(() => this.chatMediaReady).then(operation)
    this.chatMediaQueue = current.then(() => undefined, () => undefined)
    return current
  }

  /* ---- 探测与引擎（设置页） ---- */

  /**
   * @description 已知 agent 清单与引擎可用性（deep=true 实跑 --version 判 broken；refresh=true 忽略缓存强制重探）。
   */
  listAgents(deep?: boolean, refresh?: boolean) {
    return this.probe.listAgents(deep, refresh)
  }

  /**
   * @description 连接测试：spawn 适配器 → initialize 握手 → 立即结束适配器进程；零 token。
   */
  testConnection(agentId: string) {
    return this.probe.testConnection(agentId)
  }

  /**
   * @description 手动引擎目录落库前验证（候选布局匹配 + 引擎可执行性）；失败抛错不落库。
   */
  verifyEngineDir(dir: string, agentId?: string) {
    return this.probe.verifyEngineDir(dir, agentId)
  }

  /* ---- 会话生命周期 ---- */

  /**
   * @description 按适配器声明组装会话系统提示词，保留不支持该能力的 Agent 默认行为。
   * @param agentId Agent 标识。
   * @returns 支持时返回追加指令参数，否则返回空对象。
   */
  private async systemPromptParams(agentId: string): Promise<{
    systemPrompt?: { mode: 'append', content: Array<{ type: 'text', text: string }> }
  }> {
    const link = await this.pool.ensureAdapter(agentId)
    const caps = link.capabilities as ResumeCapabilities
    const capability = caps.agentCapabilities?.sessionCapabilities?.systemPrompt
      ?? caps.sessionCapabilities?.systemPrompt
    if (!capability || typeof capability !== 'object' || Array.isArray(capability))
      return {}
    return {
      systemPrompt: {
        mode: 'append',
        content: [
          {
            type: 'text',
            text: agentSystemPromptOf(this.getSettings().agentSystemPrompt),
          },
        ],
      },
    }
  }

  /**
   * @description 组装 paperbrain MCP Server 的 session/new 配置（工具面按 DOC_KEY 键空间在 mcpServer 侧分流）。
   */
  private mcpServersFor(agentId: string, docKey: string, chatId?: string): unknown {
    // 色板随会话快照注入：mcpServer 据此生成 add_annotation 的选色说明（中途改色板新会话生效）
    const annColors = annColorsOf(this.getSettings())
    // 工具分组启用清单（settings.agentToolGroups，缺项 = 启用）：mcpServer 据此过滤 tools/list
    const conf = this.getSettings().agentToolGroups as
      | Record<string, { enabled?: boolean }>
      | undefined
    const enabledGroups = AGENT_TOOL_GROUPS.filter(
      g => toolGroupEnabledOf(conf, g.id),
    ).map(g => g.id)
    return [
      {
        name: 'paperbrain',
        command: process.execPath,
        args: [
          join(__dirname, 'agentMcpServer.js'),
        ],
        env: [
          { name: 'ELECTRON_RUN_AS_NODE', value: '1' },
          { name: 'BRIDGE_PIPE', value: this.bridge.pipeName },
          { name: 'DOC_KEY', value: docKey },
          { name: 'AGENT_ID', value: agentId },
          { name: 'CHAT_ID', value: chatId ?? '' },
          {
            name: 'PB_ANN_COLORS',
            value: JSON.stringify(annColors),
          },
          {
            name: 'PB_TOOL_GROUPS',
            value: JSON.stringify(enabledGroups),
          },
        ],
      },
    ]
  }

  /**
   * @description session/new 建立原生会话并登记（阅读窗与全局聊天共用的建立出口）。
   * @throws 适配器未运行或 session/new 失败时抛错。
   */
  private async sessionNew(
    agentId: string,
    docKey: string,
    chatId?: string,
  ): Promise<{ id: string, configOptions: unknown[], modes: AgentModeState | null }> {
    const snStartedAt = Date.now()
    const sessionNew = (await this.pool.request(agentId, 'session/new', {
      cwd: this.dataDir,
      mcpServers: this.mcpServersFor(agentId, docKey, chatId),
      ...await this.systemPromptParams(agentId),
    })) as { sessionId?: unknown, configOptions?: unknown[], modes?: unknown }
    svcLog.info(`会话建立完成 agent=${agentId} docKey=${docKey} pid=${this.pool.pidOf(agentId)} 耗时=${Date.now() - snStartedAt}ms`)
    return {
      id: String(sessionNew.sessionId ?? ''),
      configOptions: sessionNew.configOptions ?? [],
      modes: modeStateOf(sessionNew.modes),
    }
  }

  /* ---- 聊天会话（chat::<chatId> 键空间；会话与消息持久化于 chats.sqlite；全局与论文绑定共用） ---- */

  /**
   * @description 新建聊天会话行（agent 须已启用）；cwd 记当前存储根；paperId 带值为论文绑定会话。
   * @throws agent 停用时抛错。
   */
  createChatSession(agentId: string, paperId?: string, fileName?: string): ChatSession {
    if (!this.probe.isEnabled(agentId))
      throw new Error('该 agent 已在设置中停用')
    return createChatSession(this.chatsHandle, agentId, this.dataDir, paperId ?? null, fileName ?? null)
  }

  /**
   * @description 获取文件的最近会话，缺少历史时可按已启用的默认 agent 创建。
   * @returns 无历史且默认 agent 缺省或停用时返回 null。
   */
  ensurePaperChatSession(paperId: string, fileName: string, agentId?: string): ChatSession | null {
    const defaultAgentId = agentId && this.probe.isEnabled(agentId)
      ? agentId
      : undefined
    return ensurePaperChatSession(this.chatsHandle, this.dataDir, paperId, fileName, defaultAgentId)
  }

  /**
   * @description 全部聊天会话（最近活跃在前；全局页/面板各自按 paperId 过滤）。
   */
  listChatSessions(): ChatSession[] {
    return listChatSessions(this.chatsHandle)
  }

  /**
   * @description 会话改名；不存在抛错。
   */
  renameChatSession(id: string, title: string): ChatSession {
    const trimmed = title.trim()
    if (!trimmed)
      throw new Error('会话标题不能为空')
    const row = renameChatSession(this.chatsHandle, id, trimmed)
    if (!row)
      throw new Error('聊天会话不存在')
    this.emit('chat-session-title-changed', row)
    return row
  }

  /**
   * @description 写入允许自动更新的标题，并通知各窗口刷新。
   * @param chatId 本地会话标识。
   * @param title 标题文本。
   * @param source 自动标题来源。
   */
  private updateAutomaticTitle(chatId: string, title: string, source: 'message' | 'agent'): void {
    const normalized = title.replace(/\s+/g, ' ').trim().slice(0, 120)
    if (!normalized)
      return
    try {
      const row = setAutomaticChatTitle(this.chatsHandle, chatId, normalized, source)
      if (row)
        this.emit('chat-session-title-changed', row)
    }
    catch (error) {
      svcLog.warn(`自动标题保存失败 chatId=${chatId}: ${error instanceof Error
        ? error.message
        : String(error)}`)
    }
  }

  /**
   * @description 删除会话（消息级联清除）并弃置内存中的 ACP 会话映射（按行的 docKey 全 agent 弃置）。
   */
  async deleteChatSession(id: string): Promise<{ ok: boolean }> {
    return this.runChatMediaOperation(async () => {
      const ok = deleteChatSession(this.chatsHandle, id)
      if (ok) {
        svcLog.info(`聊天会话删除完成: chat=${id} count=1`)
        this.dropChatSession(id)
        await cleanupChatMedia(this.chatsHandle, this.dataDir)
      }
      return { ok }
    })
  }

  /**
   * @description 空会话原地换绑 agent（一条消息未发时才允许；同时弃置内存映射，重开按新 agent 建立）。
   * @throws 会话不存在、已开始（有消息）、agent 停用时抛错。
   */
  setChatAgent(chatId: string, agentId: string): ChatSession {
    if (!this.probe.isEnabled(agentId))
      throw new Error('该 agent 已在设置中停用')
    const row = getChatSession(this.chatsHandle, chatId)
    if (!row)
      throw new Error('聊天会话不存在')
    if (hasChatMessages(this.chatsHandle, chatId)) {
      throw new Error('会话已开始，不能更换 agent')
    }
    setChatAgentId(this.chatsHandle, chatId, agentId)
    this.dropChatSession(chatId)
    const updated = getChatSession(this.chatsHandle, chatId)
    if (!updated)
      throw new Error('聊天会话不存在')
    svcLog.info(`聊天会话换绑 agent chatId=${chatId} ${row.agentId} → ${agentId}`)
    return updated
  }

  /**
   * @description 删论文级联：删除该论文全部绑定会话行并弃置相关内存映射（papers 删除路径调用）。
   */
  async deleteChatsForPaper(paperId: string): Promise<{ deleted: number }> {
    return this.runChatMediaOperation(async () => {
      const deleted = deletePaperChatSessions(this.chatsHandle, paperId)
      for (const session of this.store.dropByPaperId(paperId))
        this.releaseSession(session)
      await cleanupChatMedia(this.chatsHandle, this.dataDir)
      return { deleted }
    })
  }

  /**
   * @description 启动对账：chats 库中 paper_id 不在主库 papers 的会话行清除（跨库删论文漏网的孤儿）。
   */
  private pruneOrphanChats(): void {
    try {
      const known = new Set(
        this.handle.db.select({ id: papers.id }).from(papers).all().map(r => r.id),
      )
      for (const row of listChatSessions(this.chatsHandle)) {
        if (row.paperId != null && !known.has(row.paperId)) {
          deleteChatSession(this.chatsHandle, row.id)
          svcLog.info(`孤儿聊天会话清理 chatId=${row.id} paperId=${row.paperId}`)
        }
      }
    }
    catch (e) {
      svcLog.warn(`孤儿聊天会话对账失败（跳过）: ${e instanceof Error
        ? e.message
        : String(e)}`)
    }
  }

  /**
   * @description 会话消息（seq 升序）。
   */
  async listChatMessages(sessionId: string): Promise<ChatMessage[]> {
    return this.runChatMediaOperation(() => listChatMessages(this.chatsHandle, this.dataDir, sessionId))
  }

  /**
   * @description 读取会话中尚未关闭的历史恢复提示。
   * @param chatId 本地会话标识。
   * @returns 按消息顺序排列的提示。
   */
  listChatRecoveryMarkers(chatId: string): ChatRecoveryMarker[] {
    return listChatRecoveryMarkers(this.chatsHandle, chatId)
  }

  /**
   * @description 关闭提示并通知其他窗口刷新。
   * @param chatId 本地会话标识。
   * @param beforeSeq 提示所在消息边界。
   * @returns 关闭状态是否发生变化。
   */
  dismissChatRecoveryMarker(chatId: string, beforeSeq: number): { ok: boolean } {
    if (!Number.isInteger(beforeSeq) || beforeSeq <= 0)
      throw new Error('聊天提示顺序无效')
    const changed = dismissChatRecoveryMarker(this.chatsHandle, chatId, beforeSeq)
    if (changed)
      this.emit('chat-recovery-changed', { chatId })
    return { ok: changed }
  }

  /**
   * @description turn 终态整批落库（会话内全量替换，seq 按数组序重排）。
   * @throws 会话不存在时抛错。
   */
  async saveChatMessages(sessionId: string, messages: ChatMessage[]): Promise<{ ok: boolean }> {
    return this.runChatMediaOperation(async () => {
      if (!getChatSession(this.chatsHandle, sessionId))
        throw new Error('聊天会话不存在')
      if (!Array.isArray(messages))
        throw new TypeError('聊天消息列表无效')
      const validated = messages.map((message, seq) => {
        if (!message || typeof message !== 'object')
          throw new Error('聊天消息无效')
        return this.validateChatMessage(sessionId, { ...message, seq })
      })
      await saveChatMessages(this.chatsHandle, this.dataDir, sessionId, validated)
      return { ok: true }
    })
  }

  /**
   * @description 发送前持久化一条用户消息和图片。
   * @param chatId 本地聊天会话标识。
   * @param message 用户消息内容。
   * @returns 数据库实际写入的消息顺序号。
   * @throws 会话不存在、消息形状无效或图片无法安全保存时抛错。
   */
  async appendChatMessage(chatId: string, message: ChatMessage): Promise<{ seq: number }> {
    return this.runChatMediaOperation(async () => {
      const valid = this.validateChatMessage(chatId, message, 'user')
      if (!getChatSession(this.chatsHandle, chatId))
        throw new Error('聊天会话不存在')
      return { seq: await appendChatMessage(this.chatsHandle, this.dataDir, valid) }
    })
  }

  /**
   * @description 增量保存流式消息，避免每个输出块重新发送整段会话。
   * @param chatId 本地聊天会话标识。
   * @param message 消息当前快照及稳定顺序号。
   * @returns 更新完成。
   * @throws 会话不存在或消息形状无效时抛错。
   */
  async upsertChatMessage(chatId: string, message: ChatMessage): Promise<{ ok: boolean }> {
    return this.runChatMediaOperation(async () => {
      const valid = this.validateChatMessage(chatId, message)
      if (!getChatSession(this.chatsHandle, chatId))
        throw new Error('聊天会话不存在')
      await upsertChatMessage(this.chatsHandle, this.dataDir, valid)
      return { ok: true }
    })
  }

  /**
   * @description 在完整消息快照已持久化后确认本轮完成；较新的用户消息会保留恢复待办。
   * @param chatId 本地会话标识。
   * @param userSeq 本轮用户消息顺序号。
   * @returns 待办清除状态。
   * @throws 会话不存在或顺序号无效时抛错。
   */
  completeChatTurn(chatId: string, userSeq: number): { ok: boolean } {
    const row = getChatSession(this.chatsHandle, chatId)
    if (!row)
      throw new Error('聊天会话不存在')
    if (!Number.isInteger(userSeq) || userSeq < 0)
      throw new Error('聊天消息顺序无效')
    const completed = completeChatTurn(this.chatsHandle, chatId, userSeq)
    if (completed) {
      this.emit('chat-recovery-changed', { chatId })
      const session = this.store.getByKey(sessionKeyOf(row.agentId, chatDocKey(chatId)))
      if (session)
        session.contextSeedPending = false
    }
    return { ok: completed }
  }

  /**
   * @description 校验聊天消息 IPC 载荷并规范化其会话归属。
   */
  private validateChatMessage(chatId: string, value: ChatMessage, expectedRole?: ChatMessage['role']): ChatMessage {
    if (!value || typeof value !== 'object' || value.sessionId !== chatId)
      throw new Error('聊天消息会话标识无效')
    const roles: ChatMessage['role'][] = [
      'user',
      'assistant',
      'thought',
      'tool',
      'error',
      'system',
    ]
    if (!roles.includes(value.role) || (expectedRole && value.role !== expectedRole))
      throw new Error('聊天消息角色无效')
    if (typeof value.id !== 'string' || !value.id || value.id.length > 256 || typeof value.text !== 'string')
      throw new Error('聊天消息内容无效')
    if (!Number.isInteger(value.seq) || value.seq < 0 || typeof value.createdAt !== 'string')
      throw new Error('聊天消息顺序或时间无效')
    if (value.inputParts != null && !Array.isArray(value.inputParts))
      throw new Error('聊天消息内容块无效')
    if (value.toolCallId != null && (typeof value.toolCallId !== 'string' || value.toolCallId.length > 512))
      throw new Error('聊天工具调用标识无效')
    if (value.output != null && !Array.isArray(value.output))
      throw new Error('聊天工具结果无效')
    if (typeof value.incomplete !== 'boolean')
      throw new TypeError('聊天消息状态无效')
    if (value.startedAt != null && (typeof value.startedAt !== 'number' || !Number.isFinite(value.startedAt)))
      throw new Error('聊天消息开始时间无效')
    if (value.dur != null && (typeof value.dur !== 'number' || !Number.isFinite(value.dur) || value.dur < 0))
      throw new Error('聊天消息时长无效')
    return value
  }

  /**
   * @description 标记新上下文待在下一次发送中注入历史，并弃置可能包含半截历史的原生会话。
   * @param sessionId ACP 会话标识。
   */
  private requireContextSeedOnNextSend(sessionId: string): void {
    const session = this.store.get(sessionId)
    if (!session?.chatId)
      return
    try {
      setContextSeedPending(this.chatsHandle, session.chatId, true)
    }
    catch (error) {
      svcLog.error(`会话历史重建待办保存失败 chatId=${session.chatId}: ${error instanceof Error
        ? error.message
        : String(error)}`)
    }
    session.contextSeedPending = true
    this.dropChatSession(session.chatId)
  }

  /**
   * @description 打开聊天会话：内存映射复用 → 按原生能力协商恢复（resume 优先、load 兜底）→ 全部失败或无原生会话时新建。
   * @param agentId 负责该会话的 agent 标识。
   * @param chatId 要打开的聊天会话标识。
   * @param pages 论文绑定会话的锚点页文本（懒取；全局会话不传）。批注定位与 get_page_text 依赖该文本。
   * @param seedBeforeSeq 已追加的用户消息顺序号，供恢复提示定位。
   * @returns resumed=false 表示原生上下文重建（渲染层提示上下文已重建）。
   * @remarks 存量 cwd 与当前存储根不一致时不做原生恢复（OpenCode 等引擎要求 cwd 与创建时一致）；
   *   session/load 的历史回放事件在转发层抑制，库内持久化消息仍是展示唯一来源。
   * @throws agent 停用、会话行不存在或全部建立路径失败时抛错。
   */
  async openChatSession(
    agentId: string,
    chatId: string,
    pages?: string[],
    seedBeforeSeq?: number,
  ): Promise<{ sessionId: string, configOptions: unknown[], modes: AgentModeState | null, pendingPermissions: AgentPermissionRequest[], resumed: boolean, contextSeedPending: boolean }> {
    const row = getChatSession(this.chatsHandle, chatId)
    if (!row)
      throw new Error('聊天会话不存在')
    if (seedBeforeSeq !== undefined && (!Number.isInteger(seedBeforeSeq) || seedBeforeSeq < 0))
      throw new Error('聊天消息顺序无效')
    const docKey = docKeyOf(row)
    // 会话按聊天隔离：同文档多个聊天各自建立 ACP 会话；MCP 工具经 activeByDoc 取当前会话
    const sessionKey = sessionKeyOf(agentId, chatDocKey(chatId))
    const existing = this.store.getByKey(sessionKey)
    if (existing)
      return this.openResult(existing, !existing.contextSeedPending)
    return this.store.runExclusive(sessionKey, async () => {
      const opening = this.openingTitles.get(agentId) ?? {
        count: 0,
        titles: new Map<string, string>(),
      }
      opening.count++
      this.openingTitles.set(agentId, opening)
      try {
        return await this.doOpenChatSession(agentId, chatId, docKey, sessionKey, pages ?? [], seedBeforeSeq)
      }
      finally {
        if (--opening.count === 0)
          this.openingTitles.delete(agentId)
      }
    })
  }

  /**
   * @description 真正打开聊天会话：能力协商恢复链 + 新建兜底 + 登记绑定（单飞由 openChatSession 包裹）。
   */
  private async doOpenChatSession(
    agentId: string,
    chatId: string,
    docKey: string,
    sessionKey: string,
    pages: string[],
    seedBeforeSeq?: number,
  ): Promise<{ sessionId: string, configOptions: unknown[], modes: AgentModeState | null, pendingPermissions: AgentPermissionRequest[], resumed: boolean, contextSeedPending: boolean }> {
    const again = this.store.getByKey(sessionKey)
    if (again)
      return this.openResult(again, !again.contextSeedPending)
    if (!this.probe.isEnabled(agentId))
      throw new Error('该 agent 已在设置中停用')
    const row = getChatSession(this.chatsHandle, chatId)
    if (!row)
      throw new Error('聊天会话不存在')
    await this.pool.ensureAdapter(agentId)
    const opened = await this.restoreOrNew(agentId, row, docKey, chatId)
    const session: Session = {
      id: opened.id,
      agentId,
      docKey,
      paperId: row.paperId ?? '',
      fileName: row.fileName ?? '',
      pages,
      busy: false,
      configOptions: opened.configOptions,
      modes: opened.modes,
      pendingPermissions: [],
      chatId,
      contextSeedPending: opened.contextSeedPending,
    }
    this.store.register(session, sessionKey)
    this.bridge.bindNewSession(agentId, docKey, session)
    bindAcpSession(this.chatsHandle, chatId, opened.id, this.dataDir, opened.contextSeedPending)
    if (opened.contextSeedPending) {
      try {
        if (recordChatRecoveryMarker(this.chatsHandle, chatId, seedBeforeSeq))
          this.emit('chat-recovery-changed', { chatId })
      }
      catch (error) {
        svcLog.warn(`历史恢复提示保存失败 chatId=${chatId}: ${error instanceof Error
          ? error.message
          : String(error)}`)
      }
    }
    const earlyTitle = this.openingTitles.get(agentId)?.titles.get(opened.id)
    if (earlyTitle)
      this.updateAutomaticTitle(chatId, earlyTitle, 'agent')
    this.openingTitles.get(agentId)?.titles.delete(opened.id)
    this.scheduleIdleCheck()
    svcLog.info(`聊天会话打开 chatId=${chatId} agent=${agentId} docKey=${docKey} sessionId=${opened.id} resumed=${opened.resumed}`)
    return this.openResult(session, opened.resumed)
  }

  /**
   * @description 组装聊天会话打开结果。
   * @param session 已登记的 ACP 会话。
   * @param resumed 是否恢复了原生上下文。
   * @returns 渲染层初始化当前会话所需的 ACP 状态。
   */
  private openResult(session: Session, resumed: boolean) {
    return {
      sessionId: session.id,
      configOptions: session.configOptions,
      modes: session.modes,
      pendingPermissions: session.pendingPermissions,
      resumed,
      contextSeedPending: session.contextSeedPending === true,
    }
  }

  /**
   * @description 原生恢复链：按 initialize 能力决定尝试次序（声明 resume 优先；仅声明 loadSession 走 load；
   *   两者都未声明的桥按 resume 尝试兼容 dsh 类实现），全部失败或不可恢复时回退 session/new。
   */
  private async restoreOrNew(
    agentId: string,
    row: ChatSession,
    docKey: string,
    chatId: string,
  ): Promise<{ id: string, configOptions: unknown[], modes: AgentModeState | null, resumed: boolean, contextSeedPending: boolean }> {
    const savedAcp = row.acpSessionId ?? ''
    const hasHistory = hasChatMessages(this.chatsHandle, chatId)
    const resumable = !row.contextSeedPending && savedAcp !== '' && row.cwd === this.dataDir
    if (resumable) {
      const link = await this.pool.ensureAdapter(agentId)
      const caps = link.capabilities as ResumeCapabilities
      const resumeCapability = caps.agentCapabilities?.sessionCapabilities?.resume
        ?? caps.sessionCapabilities?.resume
      const declaredResume = resumeCapability !== undefined && resumeCapability !== null
      const declaredLoad = caps.agentCapabilities?.loadSession === true
      const attempts: Array<'resume' | 'load'> = declaredResume
        ? declaredLoad
          ? ['resume', 'load']
          : ['resume']
        : declaredLoad
          ? ['load']
          : ['resume']
      for (const kind of attempts) {
        const r = kind === 'resume'
          ? await this.tryResume(agentId, savedAcp, docKey, chatId)
          : await this.tryLoad(agentId, savedAcp, docKey, chatId)
        if (r)
          return { ...r, resumed: true, contextSeedPending: false }
      }
    }
    const contextSeedPending = hasHistory
    if (contextSeedPending)
      setContextSeedPending(this.chatsHandle, chatId, true)
    const fresh = await this.sessionNew(agentId, docKey, chatId)
    return { ...fresh, resumed: false, contextSeedPending }
  }

  /**
   * @description session/resume 恢复原生上下文（不回放历史）；失败记日志返回 null 走下一路径。
   */
  private async tryResume(agentId: string, acpSessionId: string, docKey: string, chatId: string): Promise<{ id: string, configOptions: unknown[], modes: AgentModeState | null } | null> {
    try {
      const res = (await this.pool.request(agentId, 'session/resume', {
        sessionId: acpSessionId,
        cwd: this.dataDir,
        mcpServers: this.mcpServersFor(agentId, docKey, chatId),
        ...await this.systemPromptParams(agentId),
      })) as {
        sessionId?: unknown
        configOptions?: unknown[]
        modes?: unknown
      }
      return {
        id: String(res.sessionId ?? acpSessionId),
        configOptions: res.configOptions ?? [],
        modes: modeStateOf(res.modes),
      }
    }
    catch (err) {
      svcLog.warn(`原生会话恢复失败（resume）agent=${agentId} sessionId=${acpSessionId}: ${err instanceof Error
        ? err.message
        : String(err)}`)
      return null
    }
  }

  /**
   * @description session/load 载入原生上下文（完整历史回放）；回放期间抑制流式转发，结束后解除。
   */
  private async tryLoad(agentId: string, acpSessionId: string, docKey: string, chatId: string): Promise<{ id: string, configOptions: unknown[], modes: AgentModeState | null } | null> {
    this.loadingSessions.add(acpSessionId)
    try {
      const res = (await this.pool.request(agentId, 'session/load', {
        sessionId: acpSessionId,
        cwd: this.dataDir,
        mcpServers: this.mcpServersFor(agentId, docKey, chatId),
        ...await this.systemPromptParams(agentId),
      })) as { sessionId?: unknown, configOptions?: unknown[], modes?: unknown }
      return {
        id: String(res.sessionId ?? acpSessionId),
        configOptions: res.configOptions ?? [],
        modes: modeStateOf(res.modes),
      }
    }
    catch (err) {
      svcLog.warn(`原生会话恢复失败（load）agent=${agentId} sessionId=${acpSessionId}: ${err instanceof Error
        ? err.message
        : String(err)}`)
      return null
    }
    finally {
      this.loadingSessions.delete(acpSessionId)
    }
  }

  /**
   * @description 离开聊天页时弃置该会话的内存 ACP 映射（库内持久化不受影响；重进按能力协商恢复）。
   */
  closeChatSession(chatId: string): { ok: boolean } {
    this.dropChatSession(chatId)
    return { ok: true }
  }

  /**
   * @description 更新会话配置选项（模型选择等；select 传选项 value，boolean 传 true/false）。
   * @returns 更新后的完整配置选项状态。
   */
  async setConfigOption(sessionId: string, configId: string, value: string | boolean): Promise<{ configOptions: unknown[] }> {
    const s = this.requireSession(sessionId)
    const res = (await this.pool.request(s.agentId, 'session/set_config_option', {
      sessionId,
      configId,
      value,
    })) as { configOptions?: unknown[] }
    s.configOptions = res.configOptions ?? []
    return { configOptions: s.configOptions }
  }

  /**
   * @description 调用 ACP v1 session/set_mode 切换 Agent 会话模式。
   * @param sessionId ACP 会话标识。
   * @param modeId Agent 提供的模式标识。
   * @returns Agent 当前模式状态；最终状态由 current_mode_update 通知确认。
   * @throws 会话不存在或模式不属于 Agent 当前提供的选项时抛错。
   */
  async setMode(sessionId: string, modeId: string): Promise<{ modes: AgentModeState | null }> {
    const session = this.requireSession(sessionId)
    if (!session.modes?.availableModes.some(mode => mode.id === modeId))
      throw new Error('该模式不属于 Agent 提供的选项')
    svcLog.info(`Agent 模式切换请求 agent=${session.agentId} sessionId=${sessionId} modeId=${modeId}`)
    await this.pool.request(session.agentId, 'session/set_mode', { sessionId, modeId }, { sessionId })
    svcLog.info(`Agent 模式切换已确认 agent=${session.agentId} sessionId=${sessionId} modeId=${modeId}`)
    return { modes: session.modes }
  }

  /**
   * @description 回传用户对单次 ACP 操作权限请求的选择。
   * @param requestId PaperBrain 内部请求标识。
   * @param optionId Agent 提供的 ACP 选项标识；null 表示取消。
   * @returns 请求已回传时为 true。
   */
  resolvePermission(requestId: string, optionId: string | null): { ok: boolean } {
    const ok = this.pool.resolvePermission(requestId, optionId)
    svcLog.info(`权限选择请求收到 requestId=${requestId} optionId=${optionId ?? 'cancelled'} ok=${ok}`)
    return { ok }
  }

  /* ---- 回合与流式 ---- */
  /**
   * @description 发送一条用户消息（内容块数组：文本与 base64 图片）；流式过程经 agent-update 事件推送。
   * @remarks 图片块仅在引擎确认可直读时透传（codex 适配器实锤支持、其余按 initialize 的
   *   promptCapabilities.image 声明协商）；不支持的图片块剔除，文本标注仍在，模型可经
   *   read_image 工具自行取图。
   * @throws 会话不存在（含空闲回收后失效）、会话在途、适配器失联。
   */
  async prompt(sessionId: string, parts: PromptPart[]): Promise<{ ok: boolean }> {
    const s = this.requireSession(sessionId)
    if (s.busy)
      throw new Error('上一条还在处理中')
    const userText = parts.findLast(p => p.type === 'text')
    if (s.chatId && userText?.type === 'text') {
      const body = userText.text.split(/\n\s*\n/)[0].trim()
      if (body && !/^\[[^\]\n]+\]$/.test(body))
        this.updateAutomaticTitle(s.chatId, body, 'message')
    }
    // 先置位再冷启动：ensureAdapter（spawn+握手可达数秒）期间后置位会被并发 prompt 双双穿透
    s.busy = true
    let link
    try {
      link = await this.pool.ensureAdapter(s.agentId)
    }
    catch (e) {
      s.busy = false
      this.requireContextSeedOnNextSend(sessionId)
      throw e
    }
    try {
      const res = (await this.pool.request(
        s.agentId,
        'session/prompt',
        {
          sessionId,
          prompt: contentBlocksOf(parts, s.agentId, link.capabilities),
        },
        { sessionId },
      )) as {
        stopReason?: string
      }
      this.sendUpdate(s, { sessionId, kind: 'done', stopReason: res?.stopReason })
    }
    catch (err) {
      this.sendUpdate(s, {
        sessionId,
        kind: 'error',
        message: err instanceof Error
          ? err.message
          : String(err),
      })
      this.requireContextSeedOnNextSend(sessionId)
      throw err
    }
    finally {
      this.pool.cancelPermissionRequests(sessionId)
      s.busy = false
      this.scheduleIdleCheck()
    }
    return { ok: true }
  }

  /**
   * @description 取消在途回合（session/cancel 为无 id 通知）；同时结算该会话的 prompt 请求并清 busy，避免停止后仍长时间「思考中」。
   */
  cancel(sessionId: string): { ok: boolean } {
    const s = this.store.get(sessionId)
    if (!s)
      return { ok: false }
    this.pool.notify(s.agentId, 'session/cancel', { sessionId })
    this.pool.cancelPermissionRequests(sessionId)
    this.pool.settlePrompt(sessionId, { stopReason: 'cancelled' })
    s.busy = false
    return { ok: true }
  }

  /**
   * @description 先发送已合并的文本，再结算尚未定界的警告或短回复。
   */
  private flushText(session: Session): void {
    const { id: sessionId, docKey } = session
    const pending = this.pendingText.get(sessionId)
    if (pending) {
      clearTimeout(pending.timer)
      this.pendingText.delete(sessionId)
      this.emit('agent-update', { ...pending.update, docKey: pending.docKey })
    }
    const buffer = this.warningBuffers.get(sessionId)
    if (buffer) {
      this.warningBuffers.delete(sessionId)
      this.emit('agent-update', {
        sessionId,
        docKey,
        kind: buffer.mode === 'warning'
          ? 'system'
          : 'chunk',
        text: buffer.text,
      })
    }
  }

  /**
   * @description 同一会话的连续正文或思考按固定时间窗合并，切段和终态立即按序发送。
   */
  private sendUpdate(session: Session, update: AgentUpdate): void {
    const { sessionId, kind } = update
    const { docKey } = session
    if (kind === 'chunk' || kind === 'thought') {
      if (!update.text)
        return
      const pending = this.pendingText.get(sessionId)
      if (pending && pending.update.kind === kind && pending.docKey === docKey) {
        pending.update.text += update.text
        return
      }
      this.flushText(session)
      const timer = setTimeout(() => {
        this.pendingText.delete(sessionId)
        this.emit('agent-update', { ...update, docKey })
      }, 40)
      this.pendingText.set(sessionId, { update, timer, docKey })
      return
    }
    this.flushText(session)
    this.emit('agent-update', { ...update, docKey })
  }

  /**
   * @description session/update → agent-update 事件（渲染层面板按 sessionId 过滤消费；
   *   session/load 历史回放期间丢弃，库内持久化消息为展示唯一来源）。
   */
  private forwardUpdate(agentId: string, params: Record<string, unknown>): void {
    const sessionId = String(params.sessionId ?? '')
    const u = (params.update ?? {}) as Record<string, unknown>
    const kind = String(u.sessionUpdate ?? '')
    const session = this.store.get(sessionId)
    if (kind === 'session_info_update') {
      const title = typeof u.title === 'string'
        ? u.title.trim().slice(0, 120)
        : ''
      if (!title || !sessionId)
        return
      if (session?.agentId === agentId && session.chatId) {
        this.updateAutomaticTitle(session.chatId, title, 'agent')
      }
      else if (!session) {
        const opening = this.openingTitles.get(agentId)
        if (opening && opening.titles.size < 100)
          opening.titles.set(sessionId, title)
      }
      return
    }
    if (this.loadingSessions.has(sessionId) && kind !== 'current_mode_update' && kind !== 'config_option_update' && kind !== 'usage_update')
      return
    if (!session)
      return
    if (kind !== 'agent_message_chunk' && this.warningBuffers.has(sessionId))
      this.flushText(session)
    let out: AgentUpdate | null = null
    if (kind === 'current_mode_update') {
      const currentModeId = String(u.currentModeId ?? '')
      if (session?.modes && currentModeId) {
        session.modes = { ...session.modes, currentModeId }
        out = { sessionId, kind: 'mode', modes: session.modes }
      }
    }
    else if (kind === 'config_option_update') {
      const configOptions = Array.isArray(u.configOptions)
        ? u.configOptions
        : []
      if (session)
        session.configOptions = configOptions
      out = { sessionId, kind: 'config', configOptions }
    }
    else if (kind === 'usage_update') {
      const used = u.used
      const size = u.size
      if (
        typeof used !== 'number'
        || !Number.isSafeInteger(used)
        || used < 0
        || typeof size !== 'number'
        || !Number.isSafeInteger(size)
        || size <= 0
      ) {
        svcLog.warn('[agent] 丢弃无效 ACP usage_update:', sessionId)
      }
      else {
        const rawCost = u.cost
        let cost: AgentContextUsage['cost']
        if (rawCost != null) {
          if (typeof rawCost === 'object' && !Array.isArray(rawCost)) {
            const amount = (rawCost as Record<string, unknown>).amount
            const currency = (rawCost as Record<string, unknown>).currency
            if (
              typeof amount === 'number'
              && Number.isFinite(amount)
              && amount >= 0
              && typeof currency === 'string'
              && currency.trim()
            ) {
              cost = {
                amount,
                currency: currency.trim(),
              }
            }
            else {
              svcLog.warn('[agent] 忽略无效 ACP usage_update cost:', sessionId)
            }
          }
          else {
            svcLog.warn('[agent] 忽略无效 ACP usage_update cost:', sessionId)
          }
        }
        const contextUsage: AgentContextUsage = { used, size }
        if (cost)
          contextUsage.cost = cost
        out = { sessionId, kind: 'usage', contextUsage }
      }
    }
    else if (kind === 'agent_message_chunk') {
      const content = (u.content ?? {}) as Record<string, unknown>
      const text = String(content.text ?? '')
      // codex 会话警告与正文同通道且可能拆块:缓冲至可判定长度再分段转发,警告段转 system、正文回 chunk
      let buffer = this.warningBuffers.get(sessionId)
      if (!buffer)
        buffer = { text: '', mode: 'pending' }
      buffer.text += text
      if (buffer.mode === 'pending') {
        if (buffer.text.length < KERNEL_WARNING_PREFIX.length && KERNEL_WARNING_PREFIX.startsWith(buffer.text)) {
          this.warningBuffers.set(sessionId, buffer)
        }
        else if (buffer.text.startsWith(KERNEL_WARNING_PREFIX)) {
          buffer.mode = 'warning'
          this.forwardWarningBuffer(session, buffer)
        }
        else {
          this.warningBuffers.delete(sessionId)
          out = { sessionId, kind: 'chunk', text: buffer.text }
        }
      }
      else {
        this.forwardWarningBuffer(session, buffer)
      }
    }
    else if (kind === 'agent_thought_chunk') {
      const content = (u.content ?? {}) as Record<string, unknown>
      out = {
        sessionId,
        kind: 'thought',
        text: String(content.text ?? ''),
      }
    }
    else if (kind === 'tool_call' || kind === 'tool_call_update') {
      const toolCallId = String(u.toolCallId ?? '')
      const rawTitle = u.title == null
        ? ''
        : String(u.title)
      const key = `${sessionId}::${toolCallId}`
      if (kind === 'tool_call' && rawTitle)
        this.toolTitles.set(key, rawTitle)
      const title = rawTitle || this.toolTitles.get(key) || toolCallId
      const status = String(u.status ?? kind)
      const output = normalizeToolOutput(u.content, u.rawOutput)
      out = {
        sessionId,
        kind: 'tool',
        title,
        status,
        toolCallId,
        ...(output.length
          ? { output }
          : {}),
      }
      if (status === 'completed' || status === 'failed')
        this.toolTitles.delete(key)
    }
    if (out)
      this.sendUpdate(session, out)
  }

  /**
   * @description 定界并转发已判定为警告的缓冲:段落界(空行)或长度上限前为警告段(system),其余正文回 chunk。
   */
  private forwardWarningBuffer(session: Session, buffer: WarningBuffer): void {
    const sessionId = session.id
    const boundary = buffer.text.indexOf('\n\n')
    if (boundary < 0 && buffer.text.length < KERNEL_WARNING_MAX) {
      this.warningBuffers.set(sessionId, buffer)
      return
    }
    const warning = boundary >= 0
      ? buffer.text.slice(0, boundary)
      : buffer.text
    const rest = boundary >= 0
      ? buffer.text.slice(boundary)
      : ''
    this.warningBuffers.delete(sessionId)
    this.sendUpdate(session, { sessionId, kind: 'system', text: warning })
    if (rest)
      this.sendUpdate(session, { sessionId, kind: 'chunk', text: rest })
  }

  /**
   * @description 将 Agent 权限请求加入会话并转发给对应聊天承载窗。
   * @param request Agent 提供的操作详情与授权选项。
   * @returns 请求已关联活动会话时为 true。
   */
  private forwardPermissionRequest(request: AgentPermissionRequest): boolean {
    const session = this.store.get(request.sessionId)
    if (!session) {
      svcLog.warn(`权限请求对应会话不存在 sessionId=${request.sessionId} requestId=${request.requestId}`)
      return false
    }
    this.flushText(session)
    session.pendingPermissions.push(request)
    this.permissionDocKeys.set(request.requestId, session.docKey)
    this.emit('agent-permission-request', { ...request, docKey: session.docKey })
    return true
  }

  /**
   * @description 从会话待处理列表移除权限请求并通知承载窗。
   * @param requestId PaperBrain 内部请求标识。
   * @param sessionId ACP 会话标识。
   */
  private finishPermissionRequest(requestId: string, sessionId: string): void {
    const session = this.store.get(sessionId)
    if (session)
      session.pendingPermissions = session.pendingPermissions.filter(request => request.requestId !== requestId)
    const docKey = this.permissionDocKeys.get(requestId) ?? session?.docKey
    this.permissionDocKeys.delete(requestId)
    if (docKey)
      this.emit('agent-permission-resolved', { requestId, sessionId, docKey })
  }

  /* ---- 弃置与生命周期 ---- */

  /**
   * @description 文档的最后一张标签关闭时弃置其内存 ACP 会话映射（历史已持久化于 chats.sqlite，重开按能力协商恢复）；
   *   由主进程在 tab 关闭后清点剩余标签数并调用。
   */
  handleDocClosed(docKey: string): void {
    this.dropDocSessions(docKey)
  }

  /**
   * @description 弃置文档映射前取消其会话待处理的 ACP 权限请求。
   * @param docKey 论文会话或全局聊天会话的绑定键。
   */
  private dropDocSessions(docKey: string): void {
    for (const session of this.store.handleDocClosed(docKey))
      this.releaseSession(session)
  }

  /**
   * @description 弃置单个聊天会话的内存 ACP 映射，并取消其待处理权限请求。
   * @param chatId 聊天会话 id。
   */
  private dropChatSession(chatId: string): void {
    for (const session of this.store.dropChatSession(chatId))
      this.releaseSession(session)
  }

  /**
   * @description 会话弃置时结算残余文本并释放定时器和权限请求。
   */
  private releaseSession(session: Session): void {
    this.flushText(session)
    this.pool.cancelPermissionRequests(session.id)
  }

  /**
   * @description 渲染层标注匹配应答回填（agent_annotate_resolve 路由）。
   */
  resolveAnnotate(r: Parameters<McpBridge['resolveAnnotate']>[0]): void {
    this.bridge.resolveAnnotate(r)
  }

  /**
   * @description 应用退出：杀全部适配器进程树并关闭管道桥。
   */
  dispose(): void {
    this.bridge.close()
    this.endProcesses()
  }

  /**
   * @description 结束全部引擎进程但保留管道桥（存储迁移前冻结写入用）：
   *  会话已随阅读标签关闭弃置，下次打开面板按需重建适配器。
   */
  endProcesses(): void {
    for (const { timer } of this.pendingText.values())
      clearTimeout(timer)
    this.pendingText.clear()
    this.warningBuffers.clear()
    if (this.idleTimer)
      clearTimeout(this.idleTimer)
    this.pool.killAll()
  }

  /**
   * @description 会话不存在（含空闲回收后失效）的统一错误。
   */
  private requireSession(sessionId: string): Session {
    const s = this.store.get(sessionId)
    if (!s)
      throw new Error('会话不存在或已过期，请重新打开面板')
    return s
  }

  /**
   * @description 空闲回收：无会话且无在途回合达阈值即杀全部适配器；有会话时不回收（标签还开着，会话要续用）。
   */
  private scheduleIdleCheck(): void {
    if (this.idleTimer)
      clearTimeout(this.idleTimer)
    this.idleTimer = setTimeout(() => {
      if (this.store.size > 0) {
        this.scheduleIdleCheck()
        return
      }
      svcLog.info('空闲回收：结束全部适配器进程')
      this.pool.killAll()
    }, IDLE_KILL_MS)
    this.idleTimer.unref()
  }
}

/**
 * @description 校验并归一化 ACP v1 模式状态。
 * @param value Agent 返回的未校验数据。
 * @returns 有效的模式状态；格式不完整时返回 null。
 */
function modeStateOf(value: unknown): AgentModeState | null {
  if (typeof value !== 'object' || value === null)
    return null
  const state = value as Record<string, unknown>
  if (typeof state.currentModeId !== 'string' || !Array.isArray(state.availableModes))
    return null
  const availableModes = state.availableModes
    .filter((item): item is Record<string, unknown> => typeof item === 'object' && item !== null)
    .filter(item => typeof item.id === 'string' && typeof item.name === 'string')
    .map(item => ({
      id: item.id as string,
      name: item.name as string,
      ...(typeof item.description === 'string'
        ? { description: item.description }
        : {}),
    }))
  return { currentModeId: state.currentModeId, availableModes }
}

/**
 * @description 引擎是否可直读 prompt 图片块：codex 经适配器（SUPPORTED_PROMPT_CONTENT_TYPES
 *   含 image，转 dataUrl 喂 App Server）实锤支持；其余引擎按 initialize 的
 *   promptCapabilities.image 声明协商。
 */
function imageDirect(agentId: string, caps: Record<string, unknown>): boolean {
  if (agentId === 'codex')
    return true
  const c = caps as ResumeCapabilities
  return c.agentCapabilities?.promptCapabilities?.image === true
}

/**
 * @description 渲染层内容块 → ACP session/prompt 的 prompt 数组；不可直读的图片块剔除
 *   （文本标注仍在，模型经 read_image 自取），剔除即记日志。
 */
function contentBlocksOf(
  parts: PromptPart[],
  agentId: string,
  caps: Record<string, unknown>,
): Array<Record<string, unknown>> {
  const direct = imageDirect(agentId, caps)
  const blocks: Array<Record<string, unknown>> = []
  for (const p of Array.isArray(parts)
    ? parts
    : []) {
    if (!p || typeof p !== 'object')
      continue
    if (p.type === 'text' && typeof p.text === 'string' && p.text.trim()) {
      blocks.push({ type: 'text', text: p.text })
    }
    else if (p.type === 'image' && typeof p.data === 'string' && typeof p.mimeType === 'string' && p.data) {
      if (direct) {
        blocks.push({ type: 'image', data: p.data, mimeType: p.mimeType })
      }
      else {
        svcLog.info(`引擎 ${agentId} 未声明图片直读，剔除 ${Math.round((p.data.length * 0.75) / 1024)}KB 图片块`)
      }
    }
  }
  if (!blocks.length)
    blocks.push({ type: 'text', text: '' })
  return blocks
}

/**
 * @description 从 ACP tool_call 的 content 与 rawOutput 提取渲染层可展示的输出块（text/image）。
 * @param content ACP ToolCallContent[]（content/diff/terminal 三型；只消费 content 型内的文本与图片块）。
 * @param rawOutput 各 agent 自定义形状：codex MCP 为 { result: 内容块数组 | { content: 内容块数组 }, error }。
 *                命令类为 { exit_code }；其余未知形状不产生展示块（含 base64 的对象整包文本化会撑爆面板）。
 * @remarks diff/terminal 块与纯元数据对象（已有输出文本时）不产生展示块。
 */
function normalizeToolOutput(content: unknown, rawOutput: unknown): AgentToolOutput[] {
  const blocks: AgentToolOutput[] = []
  let remainingText = 128 * 1024
  let remainingImage = 2 * 1024 * 1024
  let omitted = false
  const append = (block: AgentToolOutput): void => {
    if (blocks.length >= 64) {
      omitted = true
      return
    }
    if (block.type === 'image') {
      if (block.data.length > remainingImage || block.mimeType.length > 128) {
        omitted = true
        return
      }
      remainingImage -= block.data.length
      blocks.push(block)
      return
    }
    const text = block.text.slice(0, remainingText)
    remainingText -= text.length
    if (text)
      blocks.push({ type: 'text', text })
    omitted ||= text.length < block.text.length
  }
  const finish = (): AgentToolOutput[] => {
    if (omitted)
      blocks.push({ type: 'text', text: '部分工具输出超过显示上限，已省略。' })
    return blocks
  }
  const pushBlock = (b: unknown): void => {
    if (!b || typeof b !== 'object')
      return
    const o = b as Record<string, unknown>
    if (o.type === 'text' && typeof o.text === 'string' && o.text.trim()) {
      append({ type: 'text', text: o.text })
    }
    else if (o.type === 'image' && typeof o.data === 'string' && typeof o.mimeType === 'string') {
      append({ type: 'image', data: o.data, mimeType: o.mimeType })
    }
    else if (o.type === 'resource_link' && typeof o.uri === 'string') {
      append({ type: 'text', text: `↗ ${String(o.name ?? o.uri)}` })
    }
  }
  if (Array.isArray(content)) {
    for (const c of content) {
      const o = c as Record<string, unknown>
      if (o && o.type === 'content')
        pushBlock(o.content)
    }
  }
  if (Array.isArray(rawOutput)) {
    for (const b of rawOutput) pushBlock(b)
    return finish()
  }
  if (rawOutput && typeof rawOutput === 'object') {
    const o = rawOutput as Record<string, unknown>
    if (Array.isArray(o.result)) {
      for (const b of o.result) pushBlock(b)
    }
    else if (o.result && typeof o.result === 'object' && Array.isArray((o.result as Record<string, unknown>).content)) {
      for (const b of (o.result as Record<string, unknown>).content as unknown[]) pushBlock(b)
    }
    if (o.error != null) {
      append({ type: 'text', text: `error: ${typeof o.error === 'string'
        ? o.error
        : JSON.stringify(o.error)}` })
    }
    else if (!('result' in o) && blocks.length === 0) {
      append({
        type: 'text',
        text: JSON.stringify(rawOutput),
      })
    }
  }
  return finish()
}
