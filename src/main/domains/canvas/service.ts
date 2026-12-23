/**
 * @description 画布编排：论文 .excalidraw 附件寻址（缺省画布自动建）、元素操作结算（apply/describe/get/
 * query/duplicate）、截图渲染往返（canvas-render-request → 阅读窗导出 → canvas_render_resolve 回填）。
 * 画布文件即存储：按版本读取场景 → 变换 → 展开写回 → canvas-changed 事件刷新已开标签；
 * 损坏文件一律拒绝读写，写回前以 mtime 复核防与编辑器自动保存互相覆盖。
 */

import { randomUUID } from 'node:crypto'
import { dirname, join } from 'node:path'
import { createTextAttachment, DEFAULT_CANVAS_NAME, EMPTY_SCENE, getAttachmentByItem, insertAttachment } from '@main/domains/attachments'
import { type ElementInput } from '@main/domains/canvas/core/normalize'
import { getPaper } from '@main/domains/papers'
import { type Core, type Emitter } from '@main/infra/core'
import { checkDraft } from '@main/infra/documentFiles'
import { fileVersion } from '@main/infra/fileVersion'
import { attachmentPath } from '@main/infra/paths'
import { serialWorker } from '@main/infra/serialWorker'
import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'fs-extra'
import { type CanvasAction, type CanvasJob } from './canvasWorker'

/**
 * @description 截图渲染往返的超时（标签冷启动加载 chunk 计入）。
 */
const RENDER_TIMEOUT_MS = 15_000
const execute = serialWorker<CanvasJob, { text: string, version: string }>(join(__dirname, 'canvasWorker.js'))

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
    if (!getPaper(deps.core.handle, paperId))
      throw new Error('论文不存在')
    if (name === undefined || name === '' || name === DEFAULT_CANVAS_NAME) {
      const existing = getAttachmentByItem(deps.core.handle, paperId, DEFAULT_CANVAS_NAME)
      if (existing)
        return DEFAULT_CANVAS_NAME
      return createTextAttachment(deps.core, paperId, 'canvas')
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
    const existing = getAttachmentByItem(deps.core.handle, paperId, name)
    if (existing)
      return name
    mkdirSync(dirname(path), { recursive: true })
    if (!existsSync(path)) {
      writeFileSync(path, EMPTY_SCENE, 'utf8')
    }
    insertAttachment(deps.core.handle, paperId, 'excalidraw', name)
    return name
  }

  /**
   * @description 后台查询或暂存场景，写入前在主线程复核附件身份和版本。
   */
  async function run(paperId: string, name: string | undefined, action: CanvasAction): Promise<string> {
    const created = action.kind === 'apply' && !getAttachmentByItem(deps.core.handle, paperId, name || DEFAULT_CANVAS_NAME)
    const fileName = ensureCanvas(paperId, name)
    const path = attachmentPath(deps.core, paperId, fileName)
    const temporary = join(dirname(path), `.canvas-${randomUUID()}.tmp`)
    const job = { path, fileName, temporary, action }
    if (action.kind !== 'apply' && action.kind !== 'duplicate')
      return (await execute(job)).text

    const attachment = getAttachmentByItem(deps.core.handle, paperId, fileName)
    if (!attachment)
      throw new Error('附件不存在')
    try {
      const { text } = await execute(job, {
        commit({ version }) {
          // 与编辑器同步保存互斥，复核与原子替换之间不能让出事件循环。
          if (getAttachmentByItem(deps.core.handle, paperId, fileName)?.id !== attachment.id
            || fileVersion(path) !== version) {
            throw new Error('画布已被其他窗口修改，拒绝覆盖写回（请重新读取最新内容后再操作）')
          }
          checkDraft(path)
          renameSync(temporary, path)
        },
      })
      deps.emit('canvas-changed', { paperId, fileName })
      if (created)
        deps.openTab(paperId, fileName, fileName.replace(/\.excalidraw$/i, ''))
      return text
    }
    finally {
      rmSync(temporary, { force: true })
    }
  }

  return {
    /**
     * @description 画布结构摘要（元素清单按空间排序 + 连接关系；绑定标签文字回填到形状上）。
     * @returns Markdown 描述文本。
     */
    describe(paperId: string, name?: string): Promise<string> {
      return run(paperId, name, { kind: 'describe' })
    },

    /**
     * @description 批量元素操作：create → update → delete 顺序执行，展开写盘并广播刷新。
     * @returns 操作结果摘要文本（各操作计数与涉及 id、画布元素总数）。
     */
    apply(paperId: string, name: string | undefined, ops: CanvasApplyOps): Promise<string> {
      return run(paperId, name, { kind: 'apply', ops })
    },

    /**
     * @description 按 id 取元素详情（含其绑定标签文字）。
     * @returns 元素属性 JSON 文本。
     */
    get(paperId: string, name: string | undefined, id: string): Promise<string> {
      return run(paperId, name, { kind: 'get', id })
    },

    /**
     * @description 按类型或区域筛选元素。
     * @param filter.type 元素类型（rectangle/ellipse/diamond/arrow/text/line…）。
     * @param filter.bbox 区域 [x0, y0, x1, y1]（元素包围盒与区域相交即命中）。
     * @returns 元素摘要数组 JSON 文本。
     */
    query(paperId: string, name: string | undefined, filter: { type?: string, bbox?: number[] }): Promise<string> {
      return run(paperId, name, { kind: 'query', filter })
    },

    /**
     * @description 复制元素（含绑定标签文字；右下偏移 16px；副本箭头绑定断开、指向被复制原件）。
     * @returns 副本 id 清单文本。
     */
    duplicate(paperId: string, name: string | undefined, ids: string[]): Promise<string> {
      return run(paperId, name, { kind: 'duplicate', ids })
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
     * @description 截图渲染应答回填（canvas_render_resolve 路由）。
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
