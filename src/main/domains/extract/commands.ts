import type { Cmd, Deps } from '@main/app/backend'
import type { ExtractModelId } from '@shared/extractModels'
import { generateAnnotatedPdf } from '@main/domains/extract/annotatedPdf'
import { repair as figuresRepair, startExtraction } from '@main/domains/extract/figures'
import { extractAt, startExtraction as formulasStartExtraction } from '@main/domains/extract/formulas'
import {
  assertModelDirectoryUnlocked,
  cancelModelDownload,
  getModelStatus,
  installedModel,
  setModelDirectory,
  startModelDownload,
} from '@main/domains/extract/modelAssets'
import { extractForAttachment, getForAttachment } from '@main/domains/extract/outline'
import { cropChatImage } from '@main/domains/extract/regionCrop'
import { mergeAttachRegions } from '@main/domains/extract/regions'
import { insertTask, listRecent } from '@main/domains/extract/repos/extractTasks'
import { listFigures } from '@main/domains/extract/repos/figures'
import { listFormulas } from '@main/domains/extract/repos/formulas'
import { get } from '@main/domains/extract/repos/layoutCache'
import { findReference } from '@main/domains/extract/repos/references'
import { EXTRACT_MODEL_LABELS } from '@shared/extractModels'
import { LAYOUT_MODEL } from '@shared/lib/layoutModel'
import log from 'electron-log/main'
import { existsSync } from 'fs-extra'

/**
 * @description 校验跨进程传入的模型标识。
 */
function modelId(value: unknown): ExtractModelId {
  if (typeof value !== 'string' || !Object.hasOwn(EXTRACT_MODEL_LABELS, value)) {
    throw new Error('模型标识无效')
  }
  return value as ExtractModelId
}

/**
 * @description 模型目录改变或下载完成后恢复可执行任务，版面模型就绪时补扫文库。
 */
function refreshModelTasks(d: Deps, repair: boolean): void {
  try {
    d.extractor.notify()
    if (repair)
      figuresRepair(d.figDeps)
  }
  catch (error) {
    log.scope('extract').error('模型就绪后恢复提取任务失败', error)
  }
}

export const commands: Record<string, Cmd> = {
  /* 摘要检测（统一提取引擎：单页版面推理，Add 页预填用；交互优先级 50 同手动提取）。
   * 任务行化：插行后 Promise 桥接 rowId，worker 结算时兑现；同路径检测进行中静默回 null */
  extract_abstract: async (d, a) => {
    const p = String(a.path ?? '')
    if (!/\.pdf$/i.test(p) || !existsSync(p))
      throw new Error('PDF 文件不存在')
    if (!installedModel(d.core, 'layout'))
      return { abstract: null }
    const rowId = insertTask(d.core.localHandle, {
      kind: 'pageLayout',
      paperId: null,
      attachmentId: null,
      pdfPath: p,
      priority: 50,
    })
    if (!rowId)
      return { abstract: null }
    const wait = new Promise((resolve) => {
      d.abstractWaiters.set(rowId, resolve)
    })
    d.extractor.notify()
    return wait
  },

  /* 提取引擎抢占统计（设置页展示；实时增量经 extract-stats 事件） */
  extract_stats: d => d.extractor.getStats(),

  /* 提取记录（设置页：最近任务行，新 → 旧） */
  extract_tasks: d => ({
    tasks: listRecent(d.core.localHandle, d.core.handle, 50),
  }),

  extract_models_status: d => getModelStatus(d.core),
  extract_models_pick_directory: async (d) => {
    assertModelDirectoryUnlocked()
    const result = await d.dialog.showPickDir()
    const directory = result.filePaths[0]
    if (result.canceled || !directory)
      return { canceled: true }
    setModelDirectory(d.core, directory)
    refreshModelTasks(d, true)
    return { canceled: false }
  },
  extract_model_download: (d, a) => {
    const id = modelId(a.id)
    const repair = id === 'layout' || !installedModel(d.core, 'layout')
    return startModelDownload(d.core, id, d.emit, () => refreshModelTasks(d, repair))
  },
  extract_model_cancel_download: (_d, a) => {
    cancelModelDownload(modelId(a.id))
    return { ok: true }
  },

  /* 图表 */
  list_figures: (d, a) => ({
    figures: listFigures(d.core.handle, String(a.paperId)),
  }),

  /* 「添加到聊天」区域截图：按附件文件名 + 页码 + pt 矩形现场裁剪 */
  chat_attach_image: async (d, a) => {
    const rect = (a.rect ?? {}) as { x1?: unknown, y1?: unknown, x2?: unknown, y2?: unknown }
    const num = (v: unknown): number => {
      const n = Number(v)
      if (!Number.isFinite(n))
        throw new TypeError('区域坐标无效')
      return n
    }
    return cropChatImage(d.core, d.files, {
      paperId: String(a.paperId ?? ''),
      fileName: String(a.fileName ?? ''),
      page: num(a.page),
      rect: {
        x1: num(rect.x1),
        y1: num(rect.y1),
        x2: num(rect.x2),
        y2: num(rect.y2),
      },
    })
  },

  /* 「添加到聊天」hover 命中数据源：单页检测框合并成完整区域（页缓存直查，缺缓存空数组不触发检测） */
  page_regions: (d, a) => {
    const paperId = String(a.paperId ?? '')
    const fileName = String(a.fileName ?? '')
    const page = Number(a.page)
    if (!paperId || !fileName || !Number.isFinite(page) || page < 1)
      return { regions: [] }
    const att = d.files.getAttachmentByItem(paperId, fileName)
    if (!att)
      return { regions: [] }
    const boxes = get(d.core.localHandle, String(att.id), LAYOUT_MODEL.id, page)
    return {
      regions: mergeAttachRegions(boxes ?? [], page),
    }
  },
  extract_figures: (d, a) => {
    const n = startExtraction(d.figDeps, String(a.paperId))
    return { ok: true, queued: n }
  },
  list_formulas: (d, a) => ({
    formulas: listFormulas(d.core.handle, String(a.paperId), d.core.localHandle),
  }),
  extract_formula_at: (d, a) => {
    const number = (value: unknown, label: string): number => {
      if (typeof value !== 'number' || !Number.isFinite(value))
        throw new TypeError(`${label} 无效`)
      return value
    }
    return extractAt(
      {
        core: d.core,
        extractor: d.extractor,
        detectPool: d.figDeps.detectPool,
        taskWaiters: d.figDeps.taskWaiters,
        files: d.files,
      },
      typeof a.paperId === 'string'
        ? a.paperId
        : '',
      typeof a.fileName === 'string'
        ? a.fileName
        : '',
      {
        page: number(a.page, '页码'),
        x: number(a.x, '横向位置'),
        y: number(a.y, '纵向位置'),
      },
      number(a.pageWidth, '页面宽度'),
      number(a.pageHeight, '页面高度'),
    )
  },
  extract_formulas: (d, a) => {
    const n = formulasStartExtraction(
      {
        core: d.core,
        extractor: d.extractor,
        detectPool: d.figDeps.detectPool,
        taskWaiters: d.figDeps.taskWaiters,
        files: d.files,
      },
      String(a.paperId),
    )
    return { ok: true, queued: n }
  },
  attachment_outline_get: (d, a) =>
    getForAttachment(
      d.core,
      d.files,
      String(a.paperId ?? ''),
      String(a.fileName ?? ''),
    ),
  extract_outline: (d, a) =>
    extractForAttachment(
      {
        core: d.core,
        extractor: d.extractor,
        waiters: d.outlineWaiters,
        files: d.files,
        markLibraryDirty: d.markLibraryDirty,
      },
      String(a.paperId ?? ''),
      String(a.fileName ?? ''),
    ),

  /* 引用条目原文（正文引用点气泡）：按论文 + 附件文件名 + 编号回查 */
  reference_get: (d, a) => {
    const paperId = String(a.paperId ?? '')
    const fileName = String(a.fileName ?? '')
    const num = String(a.num ?? '')
    if (!paperId || !fileName || !num)
      return null
    const att = d.files.getAttachmentByItem(paperId, fileName)
    return att
      ? findReference(d.core.handle, att.id, num)
      : null
  },

  /* 生成检测标注 PDF（附件右键）：按当前所选模型逐页取框（缺页补检）→ 画类别色框+英文
   * 标签 → 写 <原名>.layout.pdf 并复用/插入非主附件行；完成/失败经 layout-pdf-* 事件。
   * 本调用只做前置校验与后台触发，生成中重复触发同步抛错 */
  generate_layout_pdf: (d, a) => {
    generateAnnotatedPdf(
      {
        core: d.core,
        detectPool: d.detectPool,
        emit: d.emit,
        files: d.files,
      },
      String(a.paperId ?? ''),
      String(a.attachmentId ?? ''),
    )
    return { ok: true }
  },
}
