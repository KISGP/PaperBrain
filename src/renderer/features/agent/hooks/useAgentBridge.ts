import type { AgentModeState, AgentPermissionRequest, AgentToolOutput, Annotation, AnnotationKind } from '@shared/types'
import type { PdfDocClient } from '@/features/pdf'
import { DEFAULT_ANN_COLOR } from '@shared/lib/annColors'
// ReaderPdf ↔ agent 事件桥：订阅 agent-update 流回填面板；处理 agent-annotate-request
// （anchorId+keyword → worker 定位 → 现有批注契约落库上屏 → 应答主进程）与
// agent-annotate-update（agent 补全/改写已有批注笔记 → 缓存刷新 → 应答主进程）。
import { useEffect, useRef } from 'react'
import { locateKeywordInDom } from '@/features/pdf'
import { listen } from '@/lib/ipc'
import { useAgentStore } from '../store/index'

interface AnnotateRequest {
  callId: string
  sessionId: string
  paperId: string
  fileName: string
  /** 句子锚点 id（单句 p3s2 或同页区间 p3s2-p3s4）；agent 从 get_page_text 返回文本中选取 */
  anchorId: string
  /** 该句中要高亮的关键词/短语原文（必须出现在该句文本里） */
  keyword: string
  comment: string
  color?: string
  kind?: string
}

/**
 * @description agent 补全/改写已有批注笔记的请求（主进程已校验标注归属本会话附件）。
 */
interface AnnotateUpdateRequest {
  callId: string
  sessionId: string
  paperId: string
  fileName: string
  annotationId: string
  comment: string
}

/**
 * @description agent-update 事件载荷（与主进程 AgentService 的 AgentUpdate 同形）。
 */
export interface AgentUpdate {
  sessionId: string
  kind: 'chunk' | 'thought' | 'tool' | 'status' | 'done' | 'error' | 'mode' | 'config' | 'system'
  text?: string
  title?: string
  status?: string
  toolCallId?: string
  /** 工具消息专用：规范化后的工具输出块（text/image；主进程从 ACP content 与 rawOutput 提取） */
  output?: AgentToolOutput[]
  stopReason?: string
  message?: string
  modes?: AgentModeState | null
  configOptions?: unknown[]
}

/**
 * @description ACP 权限请求已结算的事件载荷。
 */
interface PermissionResolved { requestId: string, sessionId: string }

interface Quad { x: number, y: number, w: number, h: number }

/**
 * @description 单个归一化 quad 的面积。
 */
function quadArea(q: Quad): number {
  return Math.max(0, q.w) * Math.max(0, q.h)
}

/**
 * @description 两组 quads 的交叠面积（两两求交后求和）。
 */
function overlapArea(a: Quad[], b: Quad[]): number {
  let sum = 0
  for (const x of a) {
    for (const y of b) {
      const ix = Math.max(0, Math.min(x.x + x.w, y.x + y.w) - Math.max(x.x, y.x))
      const iy = Math.max(0, Math.min(x.y + x.h, y.y + y.h) - Math.max(x.y, y.y))
      sum += ix * iy
    }
  }
  return sum
}

/**
 * @description 在同页已有批注中找与新 quads 重度重叠者（交叠 ≥ 较小者面积一半即判重复）。
 */
function findDuplicate(page: number, quads: Quad[], anns: Annotation[]): Annotation | null {
  const area = quads.reduce((s, q) => s + quadArea(q), 0)
  if (area <= 0)
    return null
  for (const a of anns) {
    for (const s of a.segments ?? []) {
      // ink 段无 quads，不参与文本重叠去重
      if (s.page !== page || !s.quads?.length)
        continue
      const inter = overlapArea(quads, s.quads)
      const other = s.quads.reduce((t, q) => t + quadArea(q), 0)
      if (inter > 0 && inter >= 0.5 * Math.min(area, other))
        return a
    }
  }
  return null
}

/**
 * @description 从锚点 id 前缀解析页码（记录用；非法返回 0）。
 */
function pageOfAnchor(id: string): number {
  const m = /^p(\d+)s/.exec(id.replace(/[〔〕]/g, '').trim())
  return m
    ? Number(m[1])
    : 0
}

/**
 * @description 订阅 agent-update 流式事件回填会话 store（按 sessionId 路由到所属文档）。
 * @remarks 停靠面板与独立聊天窗共用；事件为主进程全窗口广播，store 内部按 sessionId 查无所属则忽略。
 */
export function useAgentUpdates(): void {
  useEffect(() => {
    const store = useAgentStore.getState()
    let unUpdate: (() => void) | undefined
    let unPermission: (() => void) | undefined
    let unPermissionResolved: (() => void) | undefined
    let dead = false
    const setup = () => {
      const u1 = listen<AgentUpdate>('agent-update', (ev) => {
        const p = ev.payload
        if (!p)
          return
        if (p.kind === 'chunk')
          store.appendChunk(p.sessionId, p.text ?? '')
        else if (p.kind === 'system')
          store.systemNote(p.sessionId, p.text ?? '')
        else if (p.kind === 'thought')
          store.appendThought(p.sessionId, p.text ?? '')
        else if (p.kind === 'tool')
          store.toolNote(p.sessionId, p.title ?? '工具', p.status ?? '', p.toolCallId, p.output)
        else if (p.kind === 'mode')
          store.updateModes(p.sessionId, p.modes ?? null)
        else if (p.kind === 'config')
          store.updateConfigOptions(p.sessionId, p.configOptions ?? [])
        else if (p.kind === 'done')
          store.finish(p.sessionId, p.stopReason)
        else if (p.kind === 'error')
          store.fail(p.sessionId, p.message ?? '未知错误')
      })
      if (dead) {
        u1()
        return
      }
      unUpdate = u1
      const u2 = listen<AgentPermissionRequest>('agent-permission-request', ev => store.addPermissionRequest(ev.payload))
      if (dead) {
        u1()
        u2()
        return
      }
      unPermission = u2
      const u3 = listen<PermissionResolved>('agent-permission-resolved', (ev) => {
        store.removePermissionRequest(ev.payload.sessionId, ev.payload.requestId)
      })
      if (dead) {
        u1()
        u2()
        u3()
        return
      }
      unPermissionResolved = u3
    }
    void setup()
    return () => {
      dead = true
      try {
        unUpdate?.()
        unPermission?.()
        unPermissionResolved?.()
      }
      catch {
        /* ignore */
      }
    }
  }, [])
}

/**
 * @description 挂接 agent 事件订阅与标注执行链；仅处理本 view 文档的定位请求（广播多窗口可达）。
 */
export function useAgentBridge(args: {
  paperId: string
  fileName: string
  client: PdfDocClient | null
  pageCount: number
  addAnnotation: (
    paperId: string,
    fileName: string,
    seg: { page: number, quads: Array<{ x: number, y: number, w: number, h: number }> },
    color: string,
    kind: AnnotationKind,
  ) => Promise<Annotation | null>
  /** 更新本文档批注（返回落库成败；agent 笔记更新按此应答主进程） */
  updateAnnotation: (id: string, patch: { comment?: string }) => Promise<boolean>
  /** 当前文档已有批注（用于同位置去重，避免重复批注） */
  annotations: Annotation[]
  /** 按页取文本层表面（DOM 精确定位用）；该页文本层未渲染时返回 null，定位回退 worker 行级粗框 */
  getPageSurface?: (page: number) => { wrap: HTMLElement, container: HTMLElement } | null
}): void {
  const { paperId, fileName, client, pageCount, addAnnotation, updateAnnotation, annotations, getPageSurface } = args
  const annsRef = useRef<Annotation[]>(annotations)
  annsRef.current = annotations
  /**
   * @description 本订阅周期内桥自己落库的批注：批量请求并发到达时 React 尚未提交 setAnns，
   *  annsRef 拿不到刚建的行——去重名单桥内同步维护，防同位重复批注。
   */
  const createdRef = useRef<Annotation[]>([])
  useEffect(() => {
    createdRef.current = []
  }, [paperId, fileName, client, pageCount])

  useEffect(() => {
    let unAnnotate: (() => void) | undefined
    let dead = false

    const setup = () => {
      const u2 = listen<AnnotateRequest>('agent-annotate-request', (ev) => {
        const p = ev.payload
        if (!p || p.paperId !== paperId || p.fileName !== fileName)
          return
        void handleAnnotate(p)
      })
      if (dead) {
        u2()
        return
      }
      const u3 = listen<AnnotateUpdateRequest>('agent-annotate-update', (ev) => {
        const p = ev.payload
        if (!p || p.paperId !== paperId || p.fileName !== fileName)
          return
        void handleAnnotateUpdate(p)
      })
      if (dead) {
        u2()
        u3()
        return
      }
      unAnnotate = () => {
        u2()
        u3()
      }
    }
    void setup()
    return () => {
      dead = true
      try {
        unAnnotate?.()
      }
      catch {
        /* ignore */
      }
    }
    // 定位与落库依赖当前文档上下文（client/页数随文档切换重建订阅）
    // eslint-disable-next-line react/exhaustive-deps
  }, [
    paperId,
    fileName,
    client,
    pageCount,
    addAnnotation,
    updateAnnotation,
    getPageSurface,
  ])
  useAgentUpdates()

  /** 按 anchorId 定位句 + keyword 子片段（词边界对齐）→ 去重 → 落库上屏 → 应答主进程 */
  async function handleAnnotate(p: AnnotateRequest): Promise<void> {
    // 记录批注调用与结果（调试快照导出用），并把应答回主进程
    const record = (ok: boolean, page: number, anchorId: string, reason?: string, annotationId?: string) => {
      useAgentStore.getState().recordAnnotation(p.sessionId, {
        page,
        anchorId,
        keyword: p.keyword,
        comment: p.comment,
        kind: p.kind === 'underline'
          ? 'underline'
          : 'highlight',
        color: p.color,
        status: ok ? 'ok' : 'fail',
        reason,
        annotationId,
      })
      void window.api.agentAnnotateResolve({
        callId: p.callId,
        ok,
        annotationId,
        reason,
      })
    }
    const page = pageOfAnchor(p.anchorId)
    try {
      if (!client) {
        record(false, page, p.anchorId, '文档未就绪')
        return
      }
      // DOM 精确定位优先（与手选批注同源，像素级框住 keyword）；文本层未就绪或未命中时回退 worker 行级粗框
      const surface = getPageSurface?.(page)
      let located: Awaited<ReturnType<typeof client.locateKeyword>> | null = null
      if (surface) {
        const dom = locateKeywordInDom({ ...surface, anchorId: p.anchorId, keyword: p.keyword })
        if (dom.found) {
          located = {
            found: true,
            segments: [
              { page, quads: dom.quads },
            ],
          }
        }
      }
      if (!located)
        located = await client.locateKeyword(page, p.anchorId, p.keyword)
      if (!located.found) {
        const reason = located.reason ?? 'keyword 定位失败'
        useAgentStore.getState().appendChunk(p.sessionId, `\n〔批注失败：${reason}（${p.anchorId} / ${p.keyword}）〕\n`)
        record(false, page, p.anchorId, reason)
        return
      }
      const quads = located.segments.flatMap(s => s.quads ?? [])
      if (!quads.length) {
        record(false, page, p.anchorId, 'keyword 未产生高亮区域')
        return
      }
      const dup
        = findDuplicate(page, quads, createdRef.current) ?? findDuplicate(page, quads, annsRef.current)
      if (dup) {
        // 同位置已存在批注：不重复落库，按成功应答（幂等）
        record(true, page, p.anchorId, undefined, dup.id)
        return
      }
      const kind = (p.kind === 'underline'
        ? 'underline'
        : 'highlight') as AnnotationKind
      const ann = await addAnnotation(paperId, fileName, { page, quads }, p.color ?? DEFAULT_ANN_COLOR, kind)
      if (!ann) {
        record(false, page, p.anchorId, '批注落库失败')
        return
      }
      createdRef.current.push(ann)
      if (p.comment) {
        // 笔记写入按结果应答：失败让 agent 知道批注缺笔记（annotation 已在，重试会走去重幂等）
        const okUpd = await updateAnnotation(ann.id, { comment: p.comment })
        record(okUpd, page, p.anchorId, okUpd ? undefined : '笔记写入失败', ann.id)
        return
      }
      record(true, page, p.anchorId, undefined, ann.id)
    }
    catch (e) {
      record(false, page, p.anchorId, e instanceof Error
        ? e.message
        : String(e))
    }
  }

  /** agent 笔记更新：经现有批注更新契约落库并刷新缓存上屏 → 应答主进程 */
  async function handleAnnotateUpdate(p: AnnotateUpdateRequest): Promise<void> {
    const ok = await updateAnnotation(p.annotationId, { comment: p.comment })
    void window.api.agentAnnotateResolve({
      callId: p.callId,
      ok,
      annotationId: p.annotationId,
      reason: ok ? undefined : '批注更新失败',
    })
  }
}
