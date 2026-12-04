import type { Server, Socket } from 'node:net'
import type { Core } from '../../infra/core'
import type { DbHandle } from '../../infra/db/client'
import type { AnnotateResolve, CanvasSource, ChatDataSources, FigureImageSource, FormulaSource, Session } from './types'
import { createServer } from 'node:net'
import { createInterface } from 'node:readline'
import { isChatDocKey } from '@shared/docKey'
// MCP 工具桥（主进程侧）：命名管道服务端，接 mcpServer 子进程（见 mcpServer.ts 协议面）转来的
// 工具调用。get_page_text/list_annotations 直答（pages 注入与标注表直查）；list_images/read_image
// 经图片源能力直答（缺图自动触发后台提取）；canvas_* 经画布能力直答（读写 .excalidraw 附件与
// 截图往返）；add_annotation / update_annotation 经事件交阅读窗渲染层落库与缓存刷新（与上屏
// 同源），等应答后结算。
import { readFile } from 'fs-extra'
import * as attachmentsRepo from '../attachments'
import * as annotationsRepo from '../papers'
import { handleChatToolCall } from './chatTools'
import {
  ANNOTATE_TIMEOUT_MS,

  svcLog,
} from './types'

/**
 * @description 桥的编排依赖：会话解析（查会话表）、事件广播、图表图片源与画布能力（各域实现，装配层注入）。
 */
export interface McpBridgeDeps {
  /** 按 agentId+docKey 解析会话（session/new 返回前得 null，此后必命中） */
  resolveSession: (agentId: string, docKey: string) => Session | null
  /** 主进程事件广播（agent-annotate-request / agent-annotate-update 发往阅读窗） */
  emit: (event: string, payload: unknown) => void
  /** 图表图片源（list_images/read_image 的取数与缺图自动提取） */
  imageSource: FigureImageSource
  /** 公式读取源（list_formulas 只读取落库结果） */
  formulaSource: FormulaSource
  /** 画布能力（canvas_* 工具的取数与落盘） */
  canvas: CanvasSource
  /** 全局聊天工具的数据能力面（chat::<chatId> 键空间的 PDF 正文与检索） */
  chatData: ChatDataSources
  /** 存储上下文（chat 工具的设置双行读取） */
  core: Core
  /** 工具分组启停判定（settings.agentToolGroups 读侧；停用的工具调用直接拒绝） */
  toolEnabled: (tool: string) => boolean
}

/**
 * @description 桥连接 → 归属（hello 时的 agentId/docKey 必有；session 在绑定后非 null——绑定时序可能早/晚于 session/new 返回，结算时按 agentId+docKey 兜底）。
 */
interface BridgeLink { session: Session | null, docKey: string, agentId: string }

export class McpBridge {
  private bridge: Server | null = null
  private closed = false
  private bridgeName = ''
  private bridgeSeq = 0
  private bridgeSockets = new Map<Socket, BridgeLink>()
  /** 渲染层标注匹配在途应答（callId → 结算回调） */
  private annotateWaiters = new Map<string, (r: AnnotateResolve) => void>()

  /**
   * @description 构造 MCP 命名管道桥。
   * @param deps 桥依赖（工具开关、数据源与渲染层往返）。
   * @param handle SQLite 句柄（标注查询）。
   */
  constructor(
    private deps: McpBridgeDeps,
    /** SQLite 句柄（list_annotations 直查标注表；新增仍走渲染层契约为上屏唯一入口） */
    private handle: DbHandle,
  ) {}

  /**
   * @description 启动管道桥：mcpServer 连入按 hello 携带的 docKey 记归属（session 待绑定）；工具 call 时按 docKey 结算。
   */
  private start(): void {
    this.bridgeName = `\\\\.\\pipe\\paperbrain-agent-${process.pid}-${++this.bridgeSeq}`
    const server = createServer((sock: Socket) => {
      const rl = createInterface({ input: sock })
      rl.on('line', (raw) => {
        const line = raw.endsWith('\r')
          ? raw.slice(0, -1)
          : raw
        if (!line.trim())
          return
        let msg: Record<string, unknown>
        try {
          msg = JSON.parse(line) as Record<string, unknown>
        }
        catch {
          return
        }
        const t = String(msg.t ?? '')
        if (t === 'hello') {
          const docKey = String(msg.docKey ?? '')
          const agentId = String(msg.agentId ?? '')
          this.bridgeSockets.set(sock, { session: null, docKey, agentId })
          svcLog.info(`mcpServer 连入 agent=${agentId} docKey=${docKey}`)
          return
        }
        if (t === 'call') {
          const link = this.bridgeSockets.get(sock)
          if (!link) {
            // hello 前到达的调用无归属，直接报错（mcpServer 协议保证 hello 先行）
            sock.write(`${JSON.stringify({
              t: 'result',
              callId: String(msg.callId ?? ''),
              ok: false,
              reason: '桥连接未完成握手',
            })}\n`)
            return
          }
          const session = link.session ?? this.deps.resolveSession(link.agentId, link.docKey)
          link.session = session
          void this.handleToolCall(
            sock,
            link.docKey,
            session,
            String(msg.callId ?? ''),
            String(msg.tool ?? ''),
            (msg.args ?? {}) as Record<string, unknown>,
          )
        }
      })
      sock.on('close', () => this.bridgeSockets.delete(sock))
      sock.on('error', err => svcLog.warn(`桥连接异常: ${err.message}`))
    })
    server.on('error', err => svcLog.error(`桥监听失败: ${err.message}`))
    server.listen(this.bridgeName)
    this.bridge = server
  }

  /**
   * @description 返回会话使用的管道名，首次请求时开始监听。
   */
  get pipeName(): string {
    if (this.closed)
      throw new Error('MCP 管道桥已关闭')
    if (!this.bridge)
      this.start()
    return this.bridgeName
  }

  /**
   * @description 早于 session/new 返回连入的桥连接，在会话登记后按 agentId+docKey 补绑（晚连入的由 call 时 resolveSession 结算）。
   */
  bindNewSession(agentId: string, docKey: string, session: Session): void {
    for (const [, l] of this.bridgeSockets) {
      if (l.agentId === agentId && l.docKey === docKey && !l.session)
        l.session = session
    }
  }

  /**
   * @description 渲染层标注匹配应答回填（agent_annotate_resolve 路由）。
   */
  resolveAnnotate(r: AnnotateResolve): void {
    const waiter = this.annotateWaiters.get(r.callId)
    if (!waiter)
      return
    this.annotateWaiters.delete(r.callId)
    waiter(r)
  }

  /**
   * @description 应用退出：关闭管道桥。
   */
  close(): void {
    this.closed = true
    this.bridge?.close()
  }

  /**
   * @description MCP 工具就地结算：全局聊天走只读工具，论文工具直答或经渲染层往返。
   * @param sock 桥连接。
   * @param docKey 会话绑定键。
   * @param session 已绑定会话；未登记时为 null。
   * @param callId 工具调用 id。
   * @param tool 工具名。
   * @param args 工具参数。
   */
  private async handleToolCall(
    sock: Socket,
    docKey: string,
    session: Session | null,
    callId: string,
    tool: string,
    args: Record<string, unknown>,
  ): Promise<void> {
    let result: Record<string, unknown>
    try {
      // 分组启停拦截（tools/list 已过滤，此拦防 agent 硬调未列出的工具；按最新设置即时生效）
      if (!this.deps.toolEnabled(tool)) {
        result = { ok: false, reason: '该工具组已在设置中停用' }
      }
      else if (isChatDocKey(docKey)) {
        result = await handleChatToolCall(
          { handle: this.handle, core: this.deps.core, dataSources: this.deps.chatData },
          tool,
          args,
        )
      }
      else if (tool === 'get_page_text') {
        if (!session)
          throw new Error('会话未关联')
        const page = Number(args.page)
        if (!Number.isInteger(page) || page < 1)
          throw new Error('页码无效')
        result = {
          ok: true,
          text: page > session.pages.length
            ? ''
            : session.pages[page - 1],
        }
      }
      else if (tool === 'list_annotations') {
        if (!session)
          throw new Error('会话未关联')
        const r = listPaperAnnotations(this.handle, session.paperId, session.fileName, args.onlyEmpty === true)
        result = { ok: true, total: r.total, annotations: r.annotations }
      }
      else if (tool === 'list_images') {
        if (!session)
          throw new Error('会话未关联')
        result = this.listImages(session.paperId)
      }
      else if (tool === 'list_formulas') {
        if (!session)
          throw new Error('会话未关联')
        result = {
          ok: true,
          formulas: this.deps.formulaSource.listFormulas(session.paperId),
        }
      }
      else if (tool === 'read_image') {
        if (!session)
          throw new Error('会话未关联')
        result = await this.readImage(session.paperId, args)
      }
      else if (tool === 'canvas_describe') {
        if (!session)
          throw new Error('会话未关联')
        result = {
          ok: true,
          text: this.deps.canvas.describe(session.paperId, optName(args)),
        }
      }
      else if (tool === 'canvas_apply') {
        if (!session)
          throw new Error('会话未关联')
        result = {
          ok: true,
          text: this.deps.canvas.apply(session.paperId, optName(args), (opsOf(args) ?? {})),
        }
      }
      else if (tool === 'canvas_get') {
        if (!session)
          throw new Error('会话未关联')
        result = {
          ok: true,
          text: this.deps.canvas.get(session.paperId, optName(args), String(args.id ?? '')),
        }
      }
      else if (tool === 'canvas_query') {
        if (!session)
          throw new Error('会话未关联')
        const bbox = Array.isArray(args.bbox)
          ? (args.bbox as unknown[]).map(n => Number(n))
          : undefined
        result = {
          ok: true,
          text: this.deps.canvas.query(session.paperId, optName(args), {
            type: args.type
              ? String(args.type)
              : undefined,
            bbox: bbox && bbox.length === 4 && bbox.every(n => Number.isFinite(n))
              ? bbox
              : undefined,
          }),
        }
      }
      else if (tool === 'canvas_duplicate') {
        if (!session)
          throw new Error('会话未关联')
        const ids = Array.isArray(args.ids)
          ? (args.ids as unknown[]).map(v => String(v))
          : []
        if (!ids.length)
          throw new Error('ids 必须为非空字符串数组')
        result = {
          ok: true,
          text: this.deps.canvas.duplicate(session.paperId, optName(args), ids),
        }
      }
      else if (tool === 'canvas_screenshot') {
        if (!session)
          throw new Error('会话未关联')
        const r = await this.deps.canvas.screenshot(session.paperId, optName(args))
        result = r.ok
          ? { ok: true, text: `画布「${optName(args) ?? '画布.excalidraw'}」渲染结果`, image: r.image }
          : { ok: false, reason: r.reason }
      }
      else if (tool === 'add_annotation') {
        if (!session)
          throw new Error('会话未关联')
        result = await this.requestAnnotate(session, callId, args)
      }
      else if (tool === 'update_annotation') {
        if (!session)
          throw new Error('会话未关联')
        result = await this.requestAnnotationUpdate(session, callId, args)
      }
      else {
        throw new Error(`未知工具 ${tool}`)
      }
    }
    catch (err) {
      result = {
        ok: false,
        reason: err instanceof Error
          ? err.message
          : String(err),
      }
    }
    sock.write(`${JSON.stringify({ t: 'result', callId, ...result })}\n`)
  }

  /**
   * @description list_images：图表清单直答；无图时按提取状态自动触发并附中文说明（note 随清单一起返回给模型）。
   */
  private listImages(paperId: string): Record<string, unknown> {
    const figures = this.deps.imageSource.listFigures(paperId)
    if (figures.length > 0) {
      return {
        ok: true,
        images: figures.map(f => ({
          kind: f.kind,
          num: f.num,
          page: f.page,
          caption: capCaption(f.caption),
          pdf: f.pdfName,
        })),
      }
    }
    return {
      ok: true,
      images: [],
      note: this.ensureExtracting(paperId),
    }
  }

  /**
   * @description read_image：按 kind+num（可选 pdfName 消歧多 PDF 附件）寻址唯一图表，读原图转 base64 返回。
   * 缺图时按提取状态分流：从未提取/提取中 → 自动触发或提升优先级并返回说明（模型稍后重试）；
   * 已提取完无此号 → 列出可用编号防模型乱猜。
   */
  private async readImage(paperId: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
    const kind = String(args.kind ?? '')
    if (kind !== 'figure' && kind !== 'table')
      throw new Error('kind 必须为 figure 或 table')
    const num = Number(args.num)
    if (!Number.isInteger(num) || num < 1)
      throw new Error('num 必须为正整数')
    const pdfName = args.pdfName
      ? String(args.pdfName)
      : ''
    const label = `${kind === 'table'
      ? 'Table'
      : 'Figure'} ${num}`
    const matches = this.deps.imageSource
      .listFigures(paperId)
      .filter(f => f.kind === kind && f.num === num && (!pdfName || f.pdfName === pdfName))
    if (matches.length === 1) {
      const f = matches[0]
      const p = this.deps.imageSource.resolvePath(paperId, f.attachmentId, f.kind, f.file)
      const data = await readFile(p)
      return {
        ok: true,
        text: `${label}（第 ${f.page} 页，来源 ${f.pdfName}）${f.caption
          ? `：${f.caption}`
          : ''}`,
        image: {
          data: data.toString('base64'),
          mimeType: 'image/png',
        },
      }
    }
    if (matches.length > 1) {
      const names = [
        ...new Set(matches.map(f => f.pdfName)),
      ].join('、')
      return { ok: false, reason: `同号 ${label} 存在于多个 PDF（${names}），请带 pdfName 参数重试` }
    }
    if (!this.deps.imageSource.extractionEverRun(paperId) || this.deps.imageSource.extractionActive(paperId)) {
      return {
        ok: false,
        reason: this.ensureExtracting(paperId),
      }
    }
    return { ok: false, reason: `不存在 ${label}；已有图表：${summarizeFigures(this.deps.imageSource.listFigures(paperId))}` }
  }

  /**
   * @description 缺图保障：触发该论文图表提取（重复调用幂等，活跃行提升到交互档）；返回给模型的就绪提示。
   */
  private ensureExtracting(paperId: string): string {
    try {
      this.deps.imageSource.triggerExtraction(paperId)
    }
    catch (err) {
      return `该论文无法读取图表：${err instanceof Error
        ? err.message
        : String(err)}`
    }
    return '图表尚未就绪，请稍后重试。'
  }

  /**
   * @description 标注请求：广播到阅读窗（按锚点 id 取 quads → 落库上屏），等待渲染层应答。
   */
  private requestAnnotate(session: Session, callId: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
    return this.requestViaRenderer('agent-annotate-request', '匹配失败', {
      callId,
      sessionId: session.id,
      paperId: session.paperId,
      fileName: session.fileName,
      anchorId: String(args.anchorId ?? ''),
      keyword: String(args.keyword ?? ''),
      comment: String(args.comment ?? ''),
      color: args.color
        ? String(args.color)
        : undefined,
      kind: args.kind
        ? String(args.kind)
        : undefined,
    })
  }

  /**
   * @description 笔记更新请求：先校验标注存在且归属当前会话附件（防跨文档乱改），再广播到阅读窗。
   * （渲染层经现有批注更新契约刷新缓存与上屏），等待渲染层应答。
   */
  private async requestAnnotationUpdate(session: Session, callId: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
    const id = String(args.id ?? '')
    if (!id)
      throw new Error('id 必填')
    const comment = String(args.comment ?? '')
    if (!comment.trim())
      throw new Error('comment 必填')
    const att = attachmentsRepo.getAttachmentByItem(this.handle, session.paperId, session.fileName)
    const ann = annotationsRepo.getAnnotation(this.handle, id)
    if (!ann)
      throw new Error('标注不存在')
    if (!att || String(ann.attachmentId) !== att.id)
      throw new Error('标注不属于当前文档')
    return this.requestViaRenderer('agent-annotate-update', '更新失败', {
      callId,
      sessionId: session.id,
      paperId: session.paperId,
      fileName: session.fileName,
      annotationId: id,
      comment,
    })
  }

  /**
   * @description 渲染层往返公共段：广播事件到阅读窗并等 agent_annotate_resolve 应答（超时按失败结算）。
   */
  private requestViaRenderer(event: string, failReason: string, payload: Record<string, unknown>): Promise<Record<string, unknown>> {
    return new Promise((resolve) => {
      const callId = String(payload.callId ?? '')
      const timer = setTimeout(() => {
        this.annotateWaiters.delete(callId)
        resolve({ ok: false, reason: '标注处理超时' })
      }, ANNOTATE_TIMEOUT_MS)
      this.annotateWaiters.set(callId, (r) => {
        clearTimeout(timer)
        resolve(r.ok
          ? { ok: true, annotationId: r.annotationId }
          : { ok: false, reason: r.reason ?? failReason })
      })
      this.deps.emit(event, payload)
    })
  }
}

/**
 * @description list_annotations 的清单条目：id/类型/页码/笔记/摘录文本；quads 几何坐标不外发（模型无用，控制输出体积）。
 */
interface AnnListItem {
  id: string
  kind: string
  page: number
  comment: string
  segments: Array<{ page: number, text: string }>
}

/**
 * @description 论文批注清单取数（list_annotations / list_paper_annotations 共用实现）：
 * 按附件解析批注行并压成模型侧条目；total 恒为过滤前总数，供模型核对清单完整性。
 * @param handle 数据库句柄。
 * @param paperId 论文 id。
 * @param fileName 附件名；空串回落主 PDF 附件。
 * @param onlyEmpty true 时只返回未写笔记的批注（补笔记场景）。
 * @returns total（过滤前总数）、annotations（映射后清单）、attached（附件是否存在，供调用方决定报错形态）。
 */
export function listPaperAnnotations(
  handle: DbHandle,
  paperId: string,
  fileName: string,
  onlyEmpty: boolean,
): { total: number, annotations: AnnListItem[], attached: boolean } {
  const att = fileName
    ? attachmentsRepo.getAttachmentByItem(handle, paperId, fileName)
    : (() => {
        const m = attachmentsRepo.defaultPdfAttachment(handle, paperId)
        return m
          ? {
              id: String(m.id),
            }
          : null
      })()
  if (!att)
    return { total: 0, annotations: [], attached: false }
  const all = annotationsRepo.listAnnotations(handle, att.id)
  const list = onlyEmpty
    ? all.filter(a => !String(a.comment ?? '').trim())
    : all
  return {
    total: all.length,
    annotations: list.map(toAnnListItem),
    attached: true,
  }
}

/**
 * @description 标注行压成模型侧清单条目（写笔记的原文依据是 segments[].text）。
 */
export function toAnnListItem(a: Record<string, unknown>): AnnListItem {
  const segs = Array.isArray(a.segments)
    ? (a.segments as Array<Record<string, unknown>>)
    : []
  return {
    id: String(a.id ?? ''),
    kind: String(a.kind ?? 'highlight'),
    page: Number(a.page ?? 0),
    comment: String(a.comment ?? ''),
    segments: segs.map(s => ({
      page: Number(s.page ?? 0),
      text: String(s.text ?? ''),
    })),
  }
}

/**
 * @description 将清单中的题注限制为 120 字符以控制工具输出体积。
 */
function capCaption(caption: string | null): string {
  const t = (caption ?? '').trim()
  return t.length > 120
    ? `${t.slice(0, 120)}…`
    : t
}

/**
 * @description 画布工具的 name 参数（可选；缺省缺省画布）。
 */
function optName(args: Record<string, unknown>): string | undefined {
  return args.name
    ? String(args.name)
    : undefined
}

/**
 * @description canvas_apply 的 ops 参数。
 */
function opsOf(args: Record<string, unknown>): unknown {
  return args.ops && typeof args.ops === 'object'
    ? args.ops
    : undefined
}

/**
 * @description 图表清单压成紧凑编号摘要（如「Figure 1、3-5；Table 1」），供缺号报错引用。
 */
function summarizeFigures(figures: Array<{ kind: string, num: number }>): string {
  const parts: string[] = []
  for (const kind of ['figure', 'table']) {
    const nums = figures
      .filter(f => f.kind === kind)
      .map(f => f.num)
      .sort((a, b) => a - b)
    if (!nums.length)
      continue
    const segs: string[] = []
    let start = nums[0]
    let prev = nums[0]
    for (const n of nums.slice(1)) {
      if (n === prev + 1) {
        prev = n
        continue
      }
      segs.push(start === prev
        ? `${start}`
        : `${start}-${prev}`)
      start = n
      prev = n
    }
    segs.push(start === prev
      ? `${start}`
      : `${start}-${prev}`)
    parts.push(`${kind === 'table'
      ? 'Table'
      : 'Figure'} ${segs.join('、')}`)
  }
  return parts.join('；') || '无'
}
