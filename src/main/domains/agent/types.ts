import { type ChildProcess } from 'node:child_process'
import { type AgentContextUsage, type AgentModeState, type AgentPermissionRequest, type AgentToolOutput, type PaperTextSource } from '@shared/types'
import log from 'electron-log/main'

/**
 * @description 域日志（mcpServer 独立进程用自己的 stderr 日志，不经此对象）。
 */
export const svcLog = log.scope('agent')

/**
 * @description 面板展示的 agent 可用性条目。
 */
export interface AgentInfo {
  id: string
  name: string
  available: boolean
  enabled: boolean
  /** 引擎文件在但 --version 跑不出（装了却跑不起来；仅 deep 探测判定） */
  broken?: boolean
  source?: string
  reason?: string
  /** 引擎版本（deep 探测实跑 --version；非 deep 时透出测试连接缓存） */
  engineVersion?: string
  /** 探测命中的引擎入口完整路径（设置页详情展示实际落点） */
  enginePath?: string
  // 手动选择引擎目录时展示的目录与入口说明。
  engineDirHint?: string
}

/**
 * @description 本机缓存中的单 agent 探测快照（仅探测字段，不含 name/enabled）。
 */
export type AgentProbeEntry = Pick<
  AgentInfo,
  'id' | 'available' | 'broken' | 'source' | 'reason' | 'engineVersion' | 'enginePath'
>

/**
 * @description 连接测试结果（设置页「测试连接」按钮）。
 */
export interface AgentTestResult { ok: boolean, elapsedMs: number, engineVersion?: string, error?: string }

/**
 * @description settings.agentConfig 的单 agent 配置。
 */
export interface AgentConf {
  enabled?: boolean
  // 用户手动指定的引擎目录；按该 Agent 已知布局匹配，缺省时自动探测。
  engineDir?: string
}

/**
 * @description canvas_apply 的操作补丁：一次调用内按 create → update → delete 顺序执行。
 * create 元素骨架 type/x/y 必带（形状可带 text 生成绑定标签、箭头用 startElementId/endElementId）；
 * update 为 {id, set} 字段补丁；delete 为 id 数组（形状连带绑定箭头与标签文字）。
 */
export interface CanvasApplyOps {
  create?: Array<Record<string, unknown>>
  update?: Array<{ id: string, set: Record<string, unknown> }>
  delete?: string[]
}

/**
 * @description 截图渲染往返结果。
 */
export interface CanvasRenderResult {
  ok: boolean
  image?: { data: string, mimeType: string }
  reason?: string
}

/**
 * @description 画布能力面（canvas 域提供实现，装配层注入；agent 域不 import canvas 域）。
 * 画布 = 论文 .excalidraw 附件；name 缺省「画布.excalidraw」。
 * 文本类方法失败抛 Error，由桥统一转 ok:false 结算。
 */
export interface CanvasSource {
  /** 画布结构摘要（元素清单/连接关系） */
  describe: (paperId: string, name?: string) => Promise<string>
  /** 批量元素操作，返回结果摘要文本 */
  apply: (paperId: string, name: string | undefined, ops: CanvasApplyOps) => Promise<string>
  /** 按 id 取元素属性 JSON */
  get: (paperId: string, name: string | undefined, id: string) => Promise<string>
  /** 按类型/区域筛选元素，返回摘要 JSON */
  query: (paperId: string, name: string | undefined, filter: { type?: string, bbox?: number[] }) => Promise<string>
  /** 复制元素（右下偏移，箭头绑定断开），返回副本 id 清单 */
  duplicate: (paperId: string, name: string | undefined, ids: string[]) => Promise<string>
  /** 渲染 PNG（阅读窗往返；标签未开自动打开） */
  screenshot: (paperId: string, name: string | undefined) => Promise<CanvasRenderResult>
}

/**
 * @description 图表图片源能力（extract 域提供实现，装配层注入；agent 域不 import extract 域）。
 * list_images / read_image 工具与「缺图自动触发后台提取」都经此能力面完成。
 */
export interface FigureImageSource {
  /**
   * @description 本论文全部图表行（figures 表按 paperId 直查，pdfName 为来源 PDF 文件名）。
   */
  listFigures: (paperId: string) => Array<{
    attachmentId: string
    kind: string
    num: number
    page: number
    caption: string | null
    file: string
    pdfName: string
  }>
  /** 校验并解析图表文件绝对路径（附件不匹配/越界/文件不存在抛错） */
  resolvePath: (paperId: string, attachmentId: string, kind: string, file: string) => string
  /** 该论文是否有活跃的 figures 提取任务（pending/running） */
  extractionActive: (paperId: string) => boolean
  /** 该论文是否有过 figures 提取任务（含终态；区分「从未提取」与「提取完但无图」） */
  extractionEverRun: (paperId: string) => boolean
  /** 以最高优先级触发/提升该论文的图表提取（无 PDF 附件时抛错；重复触发幂等） */
  triggerExtraction: (paperId: string) => void
}

/**
 * @description 论文公式读取能力，由 extract 域提供已保存结果。
 */
export interface FormulaSource {
  /**
   * @description 读取论文主 PDF 中的已保存公式，不触发提取。
   */
  listFormulas: (paperId: string) => Array<{
    page: number
    num: number
    latex: string
    pdfName: string
  }>
}

/**
 * @description 单源学术检索执行能力（search 域实现注入；复用源启用校验、Key 装配与整页超时）。
 */
export interface ChatSearchRunner {
  /**
   * @description 执行一次单源检索。
   * @returns SearchPage 形状（{source, items, has_more, next}）。
   * @throws 源停用、未知源、筛选不被支持、超时或网络错误时抛错。
   */
  run: (args: { query: string, source: string, cursor: string | null, limit: number, filters?: unknown }) => Promise<unknown>
}

/**
 * @description 全局聊天工具的数据能力面（装配层注入；agent 域不 import extract/search 域）。
 */
export interface ChatDataSources {
  paperText: PaperTextSource
  search: ChatSearchRunner
}

/**
 * @description 推给渲染层面板的流式事件载荷。
 */
export interface AgentUpdate {
  sessionId: string
  /** system=agent 内核注入的提示行（如 codex 恢复会话时的模型不一致警告），非模型输出 */
  kind: 'chunk' | 'thought' | 'tool' | 'status' | 'done' | 'error' | 'mode' | 'config' | 'system' | 'usage'
  text?: string
  title?: string
  status?: string
  toolCallId?: string
  /** 工具消息专用：规范化后的工具输出块（text/image；从 ACP content 与 rawOutput 提取） */
  output?: AgentToolOutput[]
  stopReason?: string
  message?: string
  /** ACP v1 模式状态更新专用。 */
  modes?: AgentModeState | null
  /** ACP 会话配置选项更新专用。 */
  configOptions?: unknown[]
  /** ACP 上下文用量更新专用。 */
  contextUsage?: AgentContextUsage
}

/**
 * @description 渲染层标注匹配的应答（agent_annotate_resolve 路由回填）。
 */
export interface AnnotateResolve { callId: string, ok: boolean, annotationId?: string, reason?: string }

export interface Session {
  id: string
  agentId: string
  docKey: string
  paperId: string
  fileName: string
  /** 每页文本（下标 0 = 第 1 页；每句前缀句子锚点 id 〔p3s2〕，供 agent 逐页读取并按 id 批注） */
  pages: string[]
  busy: boolean
  /** 会话配置选项（模型选择等，session/new 与 resume 响应透传；set_config_option 后更新） */
  configOptions: unknown[]
  /** ACP v1 会话模式状态。 */
  modes: AgentModeState | null
  /** 当前未结算的单次操作授权请求。 */
  pendingPermissions: AgentPermissionRequest[]
  /** 全局聊天会话的 chat_sessions.id（阅读窗论文会话无此字段） */
  chatId?: string
  /** 原生上下文不可恢复后，等待渲染层在下一次真实发送中补入本地历史。 */
  contextSeedPending?: boolean
}

export interface Pending {
  resolve: (v: unknown) => void
  reject: (e: Error) => void
  /** 超时计时器（无超时的长请求为 null） */
  timer: NodeJS.Timeout | null
  /** 发起的方法名（超时/失败错误定位阶段） */
  method: string
  /** 发起时刻（毫秒时间戳，计算耗时） */
  startedAt: number
  /** 归属会话（仅 session/prompt 记录，取消时按 sessionId 精确清理） */
  sessionId?: string
}

/**
 * @description 单 agent 的适配器连接：一个 agent 一条适配器进程与请求通道。
 */
export interface AdapterLink {
  child: ChildProcess
  ready: Promise<void>
  nextReqId: number
  pending: Map<number, Pending>
  /** 适配器 stderr 尾部（最近 500 字符，失败错误附带以定位根因） */
  stderrTail: string
  /** initialize 响应（agentCapabilities.loadSession、sessionCapabilities.resume 等恢复能力协商依据） */
  capabilities: Record<string, unknown>
}

/**
 * @description 空闲回收阈值：适配器无活动会话且无在途回合达此时长即结束适配器进程。
 */
export const IDLE_KILL_MS = 10 * 60 * 1000
/**
 * @description 渲染层标注匹配应答超时。
 */
export const ANNOTATE_TIMEOUT_MS = 30_000
/**
 * @description 连接阶段（initialize / session/new）请求超时：覆盖适配器冷启动（codex/claude 冷启可达 30s+）。
 */
export const CONNECT_TIMEOUT_MS = 45_000
/**
 * @description 常规请求（session/list、resume、set_config_option 等）超时。
 */
export const GENERAL_TIMEOUT_MS = 120_000
