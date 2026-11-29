import type { Core, Emitter } from '../../infra/core'
import type { ElementInput } from './core/normalize'
import type { ExcalidrawBoundElement, ServerElement } from './types'
import { dirname } from 'node:path'
// 画布编排：论文 .excalidraw 附件寻址（缺省画布自动建）、元素操作结算（apply/describe/get/
// query/duplicate）、截图渲染往返（canvas-render-request → 阅读窗导出 → canvas_render_resolve 回填）。
// 画布文件即存储：每次操作读文件 → 变换 → 展开写回 → canvas-changed 事件刷新已开标签；
// 损坏文件一律拒绝读写，写回前以 mtime 复核防与编辑器自动保存互相覆盖。
import { existsSync, mkdirSync, statSync, writeFileSync } from 'fs-extra'
import { attachmentPath } from '../../infra/paths'
import * as attachments from '../attachments'
import * as papersRepo from '../papers'
import { describeScene } from './core/describe'
import { expandElementsForExport } from './core/expandElements'
import { prepareElement, prepareElementUpdate } from './core/normalize'

/**
 * @description 截图渲染往返的超时（标签冷启动加载 chunk 计入）。
 */
const RENDER_TIMEOUT_MS = 15_000

/**
 * @description 画布域装配依赖。
 */
export interface CanvasDeps {
  core: Core
  /** 主进程事件广播（canvas-changed / canvas-render-request，全部窗口与阅读 view 可达） */
  emit: Emitter
  /** 打开/聚焦画布标签（readerTabs.openTab） */
  openTab: (paperId: string, fileName: string, title: string) => void
  /** 该文档的标签是否已打开 */
  isTabOpen: (paperId: string, fileName: string) => boolean
}

/**
 * @description canvas_apply 的操作补丁（create/update/delete 一次调用内按序执行：create → update → delete）。
 */
export interface CanvasApplyOps {
  /** 创建元素骨架：type/x/y 必带；形状可带 text（生成绑定标签）；箭头用 startElementId/endElementId 绑定形状 */
  create?: ElementInput[]
  /** 按 id 修改字段（x/y/width/height/text/颜色等；text 改形状时同步其绑定标签） */
  update?: Array<{ id: string, set: Record<string, unknown> }>
  /** 按 id 删除（形状连带其绑定箭头与标签文字） */
  delete?: string[]
}

/**
 * @description 截图往返结果。
 */
export interface CanvasRenderResult {
  ok: boolean
  /** PNG base64（ok 时存在） */
  image?: { data: string, mimeType: string }
  reason?: string
}

/**
 * @description 解析后的场景。
 */
interface ParsedScene {
  elements: ServerElement[]
  appState: Record<string, unknown>
  files: Record<string, unknown>
}

/**
 * @description 缺省画布文件名（与手动「新建画布」同源）。
 */
const DEFAULT_CANVAS_NAME = '画布.excalidraw'

/**
 * @description 场景文本解析：JSON 损坏或结构缺失时抛错——拒绝把损坏内容当空场景，
 * 否则后续写回会把原文件覆盖为近乎空的画布（内容不可恢复，与阅读窗编辑器的拒开守卫同一立场）。
 */
function parseScene(text: string): ParsedScene {
  let parsed: { elements?: unknown, appState?: Record<string, unknown>, files?: Record<string, unknown> }
  try {
    parsed = JSON.parse(text) as typeof parsed
  }
  catch (e) {
    throw new Error(`画布文件损坏，拒绝读取以防止覆盖原内容: ${(e as Error).message}`)
  }
  if (!parsed || !Array.isArray(parsed.elements)) {
    throw new Error('画布文件结构异常（缺少 elements 数组），拒绝读取以防止覆盖原内容')
  }
  return {
    elements: parsed.elements as ServerElement[],
    appState: parsed.appState ?? {},
    files: parsed.files ?? {},
  }
}

/**
 * @description 序列化落盘场景（保持编辑器写盘同构：type/version/source + elements/appState/files）。
 */
function serializeScene(scene: ParsedScene): string {
  return JSON.stringify({
    type: 'excalidraw',
    version: 2,
    source: 'PaperBrain',
    elements: scene.elements,
    appState: scene.appState,
    files: scene.files,
  })
}

/**
 * @description 形状上绑定标签的文字回填（describe/query 用；真实场景的标签文字挂在独立文本元素上）。
 */
function labelOf(el: ServerElement, byId: Map<string, ServerElement>): string | undefined {
  const ref = (el.boundElements)?.find(b => b.type === 'text')
  if (!ref)
    return undefined
  const child = byId.get(ref.id)
  return child && child.type === 'text'
    ? child.text
    : undefined
}

/**
 * @description 画布服务工厂：装配出画布能力面对象（agent 桥经 CanvasSource 消费；resolveRender 供 IPC 回填）。
 * @param deps 域装配依赖（core/事件广播/标签开关）。
 */
export function createCanvasService(deps: CanvasDeps) {
  const renderWaiters = new Map<string, (r: CanvasRenderResult) => void>()

  /**
   * @description 定位画布附件：缺省名未建时自动建「画布.excalidraw」（重名追加序号）；显式名未登记时。
   * 建空场景并登记（磁盘已有同名文件则只补登记行，不覆盖内容）。
   * @returns 实际画布文件名。
   * @throws 论文不存在、文件名非法、显式名非 .excalidraw 扩展名。
   */
  function ensureCanvas(paperId: string, name?: string): string {
    if (!papersRepo.getPaper(deps.core.handle, paperId))
      throw new Error('论文不存在')
    if (name === undefined || name === '' || name === DEFAULT_CANVAS_NAME) {
      const existing = attachments.getAttachmentByItem(deps.core.handle, paperId, DEFAULT_CANVAS_NAME)
      if (existing)
        return DEFAULT_CANVAS_NAME
      const created = attachments.createCanvas(deps.core, paperId) as { ok: boolean, name: string }
      return created.name
    }
    let path: string
    try {
      path = attachmentPath(deps.core, paperId, name)
    }
    catch {
      throw new Error('画布文件名非法')
    }
    if (!/\.excalidraw$/i.test(name))
      throw new Error('画布文件名必须以 .excalidraw 结尾')
    const existing = attachments.getAttachmentByItem(deps.core.handle, paperId, name)
    if (existing)
      return name
    mkdirSync(dirname(path), { recursive: true })
    if (!existsSync(path)) {
      writeFileSync(path, '{"type":"excalidraw","version":2,"source":"PaperBrain","elements":[],"appState":{},"files":{}}', 'utf8')
    }
    attachments.insertAttachment(deps.core.handle, paperId, 'excalidraw', name)
    return name
  }

  /** 读当前场景（文件即真相；损坏降级空场景） */
  function readScene(paperId: string, fileName: string): ParsedScene {
    return parseScene(attachments.readText(deps.core, paperId, fileName))
  }

  /**
   * 写场景 + 广播刷新事件（已开标签以文件为准重载）。elements 为展开后的可落盘元素；
   * expectMtime 给出时先复核文件未被外部改动——画布文件即存储，阅读窗编辑器自动保存
   * 与工具读改写之间靠 mtime 复核互斥，防后写者整体覆盖先写者。
   */
  function writeScene(
    paperId: string,
    fileName: string,
    scene: { elements: unknown[], appState: Record<string, unknown>, files: Record<string, unknown> },
    expectMtime?: number,
  ): void {
    if (expectMtime !== undefined) {
      const cur = statSync(attachmentPath(deps.core, paperId, fileName)).mtimeMs
      if (cur !== expectMtime) {
        throw new Error('画布已被其他窗口修改，拒绝覆盖写回（请重新读取最新内容后再操作）')
      }
    }
    attachments.writeText(deps.core, paperId, fileName, serializeScene(scene as ParsedScene))
    deps.emit('canvas-changed', { paperId, fileName })
  }

  return {
    /**
     * @description 画布结构摘要（元素清单按空间排序 + 连接关系；绑定标签文字回填到形状上）。
     * @returns Markdown 描述文本。
     */
    describe(paperId: string, name?: string): string {
      const fileName = ensureCanvas(paperId, name)
      const scene = readScene(paperId, fileName)
      const byId = new Map(scene.elements.map(e => [e.id, e]))
      const enriched = scene.elements.map((e) => {
        const label = labelOf(e, byId)
        return label
          ? ({
              ...e,
              label: { text: label },
            })
          : e
      })
      return describeScene(enriched)
    },

    /**
     * @description 批量元素操作：create → update → delete 顺序执行，展开写盘并广播刷新。
     * @returns 操作结果摘要文本（各操作计数与涉及 id、画布元素总数）。
     */
    apply(paperId: string, name: string | undefined, ops: CanvasApplyOps): string {
      const createdFile = !attachments.getAttachmentByItem(deps.core.handle, paperId, name ?? DEFAULT_CANVAS_NAME)
      const fileName = ensureCanvas(paperId, name)
      const filePath = attachmentPath(deps.core, paperId, fileName)
      const expectMtime = existsSync(filePath)
        ? statSync(filePath).mtimeMs
        : undefined
      const scene = readScene(paperId, fileName)
      const elements = [...scene.elements]
      const byId = new Map(elements.map(e => [e.id, e]))
      const createdIds: string[] = []
      const updatedIds: string[] = []
      const deletedIds: string[] = []

      // create：规范化后追加（label 由展开阶段生成绑定文本）
      for (const input of ops.create ?? []) {
        const el = prepareElement(input)
        elements.push(el)
        byId.set(el.id, el)
        createdIds.push(el.id)
      }

      // update：字段补丁；形状 text 直接同步到绑定标签（展开的 hasBoundText 跳过路径不会重写标签）
      for (const op of ops.update ?? []) {
        const target = byId.get(op.id)
        if (!target)
          throw new Error(`元素不存在: ${op.id}`)
        const set = { ...op.set }
        const hasBoundText = (target.boundElements as readonly ExcalidrawBoundElement[] | null)?.some(b => b.type === 'text')
        if (set.text !== undefined && target.type !== 'text' && hasBoundText) {
          const ref = (target.boundElements as readonly ExcalidrawBoundElement[]).find(b => b.type === 'text')
          const child = ref
            ? byId.get(ref.id)
            : undefined
          if (child && child.type === 'text') {
            byId.set(child.id, {
              ...child,
              text: String(set.text),
              originalText: String(set.text),
              updatedAt: new Date().toISOString(),
            })
            for (let i = 0; i < elements.length; i++) {
              if (elements[i].id === child.id)
                elements[i] = byId.get(child.id)!
            }
          }
          delete set.text
        }
        const patch = prepareElementUpdate(op.id, set, target.type)
        const merged = {
          ...target,
          ...patch,
        }
        byId.set(op.id, merged)
        for (let i = 0; i < elements.length; i++) {
          if (elements[i].id === op.id)
            elements[i] = merged
        }
        updatedIds.push(op.id)
      }

      // delete：级联绑定箭头与标签文字，并清幸存元素上指向被删元素的 boundElements 引用
      const deletedSet = new Set<string>(ops.delete ?? [])
      if (deletedSet.size > 0) {
        for (const el of elements) {
          const sb = el.startBinding as { elementId?: string } | null | undefined
          const eb = el.endBinding as { elementId?: string } | null | undefined
          if ((el.type === 'arrow' || el.type === 'line') && ((sb?.elementId && deletedSet.has(sb.elementId)) || (eb?.elementId && deletedSet.has(eb.elementId)))) {
            deletedSet.add(el.id)
          }
          if (el.type === 'text' && el.containerId && deletedSet.has(el.containerId)) {
            deletedSet.add(el.id)
          }
        }
        for (const el of elements) {
          if (deletedSet.has(el.id) || !el.boundElements)
            continue
          const refs = (el.boundElements).filter(b => !deletedSet.has(b.id))
          el.boundElements = refs.length ? refs : null
        }
        for (let i = elements.length - 1; i >= 0; i--) {
          if (deletedSet.has(elements[i].id)) {
            deletedIds.push(elements[i].id)
            byId.delete(elements[i].id)
            elements.splice(i, 1)
          }
        }
      }

      if (!createdIds.length && !updatedIds.length && !deletedIds.length) {
        throw new Error('ops 为空：需要 create/update/delete 至少一项')
      }

      writeScene(paperId, fileName, {
        elements: expandElementsForExport(elements, { deterministic: true }),
        appState: scene.appState,
        files: scene.files,
      }, expectMtime)
      // 新建画布即自动开标签（后续写入不再抢焦点，用户按需自行打开）
      if (createdFile) {
        deps.openTab(paperId, fileName, fileName.replace(/\.excalidraw$/i, ''))
      }
      const parts: string[] = []
      if (createdIds.length)
        parts.push(`新建 ${createdIds.length} 个元素（id: ${createdIds.join(', ')}）`)
      if (updatedIds.length)
        parts.push(`修改 ${updatedIds.length} 个元素（id: ${updatedIds.join(', ')}）`)
      if (deletedIds.length)
        parts.push(`删除 ${deletedIds.length} 个元素`)
      parts.push(`画布「${fileName}」现有 ${elements.length} 个元素`)
      return parts.join('；')
    },

    /**
     * @description 按 id 取元素详情（含其绑定标签文字）。
     * @returns 元素属性 JSON 文本。
     */
    get(paperId: string, name: string | undefined, id: string): string {
      const fileName = ensureCanvas(paperId, name)
      const scene = readScene(paperId, fileName)
      const byId = new Map(scene.elements.map(e => [e.id, e]))
      const el = byId.get(id)
      if (!el)
        throw new Error(`元素不存在: ${id}`)
      const label = labelOf(el, byId)
      return JSON.stringify(label
        ? {
            ...el,
            label: { text: label },
          }
        : el)
    },

    /**
     * @description 按类型或区域筛选元素。
     * @param filter.type 元素类型（rectangle/ellipse/diamond/arrow/text/line…）。
     * @param filter.bbox 区域 [x0, y0, x1, y1]（元素包围盒与区域相交即命中）。
     * @returns 元素摘要数组 JSON 文本。
     */
    query(paperId: string, name: string | undefined, filter: { type?: string, bbox?: number[] }): string {
      const fileName = ensureCanvas(paperId, name)
      const scene = readScene(paperId, fileName)
      const byId = new Map(scene.elements.map(e => [e.id, e]))
      const bbox = filter.bbox
      if (bbox && (!Array.isArray(bbox) || bbox.length !== 4 || bbox.some(n => typeof n !== 'number' || Number.isNaN(n)))) {
        throw new Error('bbox 必须为 [x0, y0, x1, y1] 数字数组')
      }
      const hits = scene.elements.filter((el) => {
        if (filter.type && el.type !== filter.type)
          return false
        if (bbox) {
          const w = el.width || 0
          const h = el.height || 0
          if (el.x + w < bbox[0] || el.x > bbox[2] || el.y + h < bbox[1] || el.y > bbox[3])
            return false
        }
        return true
      })
      const brief = hits.map(el => ({
        id: el.id,
        type: el.type,
        x: el.x,
        y: el.y,
        width: el.width,
        height: el.height,
        text: el.type === 'text'
          ? el.text
          : labelOf(el, byId),
      }))
      return JSON.stringify({ total: scene.elements.length, matched: brief.length, elements: brief })
    },

    /**
     * @description 复制元素（含绑定标签文字；右下偏移 16px；副本箭头绑定断开、指向被复制原件）。
     * @returns 副本 id 清单文本。
     */
    duplicate(paperId: string, name: string | undefined, ids: string[]): string {
      const fileName = ensureCanvas(paperId, name)
      const filePath = attachmentPath(deps.core, paperId, fileName)
      const expectMtime = existsSync(filePath)
        ? statSync(filePath).mtimeMs
        : undefined
      const scene = readScene(paperId, fileName)
      const byId = new Map(scene.elements.map(e => [e.id, e]))
      const OFFSET = 16
      const newIds: string[] = []
      const clones: ServerElement[] = []
      for (const id of ids) {
        const src = byId.get(id)
        if (!src)
          throw new Error(`元素不存在: ${id}`)
        const newId = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`
        const clone = {
          ...src,
          id: newId,
          x: src.x + OFFSET,
          y: src.y + OFFSET,
          seed: undefined,
          versionNonce: undefined,
        } as ServerElement
        if (clone.type === 'arrow' || clone.type === 'line') {
          clone.startBinding = null
          clone.endBinding = null
        }
        // 绑定标签文字一并复制（新 id、容器指向副本）；指向原件的箭头引用不随副本带走，
        // 展开阶段按副本绑定（已断开）重扫，不会误挂
        if (clone.boundElements) {
          const textRefs: ExcalidrawBoundElement[] = []
          for (const b of clone.boundElements) {
            if (b.type !== 'text')
              continue
            const child = byId.get(b.id)
            const childNewId = `${newId}-label`
            if (child && child.type === 'text') {
              clones.push({
                ...child,
                id: childNewId,
                x: child.x + OFFSET,
                y: child.y + OFFSET,
                containerId: newId,
                seed: undefined,
                versionNonce: undefined,
              })
            }
            textRefs.push({ type: 'text', id: childNewId })
          }
          clone.boundElements = textRefs.length ? textRefs : null
        }
        clones.push(clone)
        newIds.push(newId)
      }
      writeScene(paperId, fileName, {
        elements: expandElementsForExport([
          ...scene.elements,
          ...clones,
        ], { deterministic: true }),
        appState: scene.appState,
        files: scene.files,
      }, expectMtime)
      return `已复制 ${newIds.length} 个元素，副本 id: ${newIds.join(', ')}`
    },

    /**
     * @description 渲染画布为 PNG（阅读窗 exportToBlob 往返；标签未开时自动打开）。
     * @returns ok + PNG base64，或失败原因。
     */
    async screenshot(paperId: string, name?: string): Promise<CanvasRenderResult> {
      const fileName = ensureCanvas(paperId, name)
      if (!deps.isTabOpen(paperId, fileName)) {
        deps.openTab(paperId, fileName, fileName.replace(/\.excalidraw$/i, ''))
      }
      return new Promise<CanvasRenderResult>((resolve) => {
        const callId = `r${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
        const timer = setTimeout(() => {
          renderWaiters.delete(callId)
          resolve({ ok: false, reason: '渲染超时（画布标签未就绪）' })
        }, RENDER_TIMEOUT_MS)
        renderWaiters.set(callId, (r) => {
          clearTimeout(timer)
          resolve(r)
        })
        deps.emit('canvas-render-request', { callId, paperId, fileName })
      })
    },

    /**
     * @description @description 截图渲染应答回填（canvas_render_resolve 路由）。
     */
    resolveRender(callId: string, result: CanvasRenderResult): void {
      const waiter = renderWaiters.get(callId)
      if (!waiter)
        return
      renderWaiters.delete(callId)
      waiter(result)
    },
  }
}

export type CanvasService = ReturnType<typeof createCanvasService>
