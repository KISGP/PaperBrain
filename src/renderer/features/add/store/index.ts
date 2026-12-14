/**
 * @description 添加论文页会话常驻状态：分段模式 / 网页入库面板 / PDF 单文件与批量队列的全部状态，
 * 以及 PDF 元数据与摘要提取的双泵编排（模块级队列 + 顺序守卫泵，切视图卸载不中断）。
 * 纯内存态：重启即清，不落盘（PDF File 引用本质无法跨重启）；入库成功后由组件调 reset 清空连续录入。
 */

import { EMPTY_FORM, type FormState, mergeEmpty, patchFromMeta, patchFromPdfMeta } from '@renderer/features/add/lib/form'
import { extractPdfMeta } from '@renderer/features/add/lib/pdfMeta'
import { type BulkAddResult, type CaptureAttachment } from '@shared/types'
import toast from 'react-hot-toast'
import { create } from 'zustand'

export type AddMode = 'pdf' | 'web'

/**
 * @description 网页面板阶段：idle 待输入 / fetching 抓取中 / ready 预览编辑。
 */
export type FetchPhase = 'idle' | 'fetching' | 'ready'

/**
 * @description PDF 单文件提取态：idle 已解析 / extracting 提取中 / failed 提取失败（可手填，文件仍会在入库时挂载）。
 */
export type PdfSingleState = 'idle' | 'extracting' | 'failed'

/**
 * @description 单文件源文件引用（File 在登记时捕获，path 已同步取好）。
 */
export interface PdfFileRef {
  name: string
  path: string
  file: File
}

/**
 * @description 队列行状态机：queued 排队 / extracting 提取中 / ready 可提交 / failed 提取失败（不参与提交）。
 */
export type QueueRowStatus = 'queued' | 'extracting' | 'ready' | 'failed'

/**
 * @description 批量队列行（form / autoFields 随提取与手动编辑演进；dup / submitError 在提交阶段落定）。
 */
export interface QueueRow {
  id: string
  /** 源文件名（展示） */
  name: string
  /** 磁盘绝对路径（入库后挂附件用） */
  path: string
  status: QueueRowStatus
  /** 提取失败原因（status=failed） */
  error?: string
  form: FormState
  autoFields: Set<keyof FormState>
  /** 摘要引擎识别中（元数据就绪后异步补齐，成败均静默） */
  abstractBusy?: boolean
  /** 提交时后端查重命中（已在库，跳过且不再参与提交） */
  dup?: boolean
  /** 提交失败原因（非查重错误，可重试） */
  submitError?: string
}

/** 队列行 id 会话级自增（仅作 React 键与表单 id 前缀，无持久化语义） */
let rowSeq = 0
function newRowId(): string {
  rowSeq += 1
  return `row${rowSeq}`
}

/**
 * @description 元数据提取队列任务（File 引用在入队时捕获；path 已同步取好）。
 */
interface MetaTask {
  id: string
  path: string
  file: File
}

/* ---------- 提取泵模块级机制：队列、守卫与单文件流程代号在模块存活，切视图不中断 ---------- */
const metaQueue: MetaTask[] = []
/** 行 id → 原始文件（提取失败后重试用；行移除时清理） */
const metaFiles = new Map<string, { path: string, file: File }>()
const abstractQueue: Array<{ id: string, path: string }> = []
let pumpingMeta = false
let pumpingAbstract = false
/** 单文件流程代号：切队列或清空后递增，使在途预填回调失效（不写入已重置的单文件表单） */
let singleRun = 0

interface AddStore {
  mode: AddMode
  setMode: (mode: AddMode) => void

  /* ---------- 网页入库面板 ---------- */
  webInput: string
  webPhase: FetchPhase
  /** 抓取失败文案（idle 态显示） */
  webError: string
  webForm: FormState
  /** 抓取到的 PDF 直链（仅本次下载用，入库后即弃，不落库） */
  webPdfUrl: string
  /** 抓到的附件清单（展示用：名称 + 类型，不含下载地址） */
  webAttachments: CaptureAttachment[]
  /** 本次入库是否下载 PDF（null=跟随设置页 autoDownloadPdf；改动仅本次生效、不回写设置） */
  webDownloadPdf: boolean | null
  webBusy: boolean
  setWebInput: (v: string) => void
  /** 抓取网页链接或裸 DOI 的元数据（主进程归一化后交给本地转换器服务）：失败抛错，成功转 ready、失败回 idle 带错误文案 */
  fetchWebMeta: (raw: string) => Promise<void>
  editWebForm: (patch: Partial<FormState>) => void
  setWebBusy: (v: boolean) => void
  setWebDownloadPdf: (v: boolean) => void
  /** 入库成功后的连续录入清空 */
  resetWeb: () => void

  /* ---------- PDF 单文件 ---------- */
  pdf: PdfFileRef | null
  pdfState: PdfSingleState
  /** 提取失败原因（pdfState=failed） */
  pdfError: string
  pdfForm: FormState
  /** 本地 PDF 自动提取预填的字段（手填不记）；该字段被手动编辑即移除 */
  pdfAutoFields: Set<keyof FormState>
  pdfBusy: boolean
  setPdfBusy: (v: boolean) => void
  /** 移除单文件（在途预填回调按代号失效） */
  clearPdf: () => void
  /** 单文件入库成功后的连续录入清空 */
  resetPdfSingle: () => void

  /* ---------- PDF 队列 ---------- */
  rows: QueueRow[]
  submitting: boolean
  setSubmitting: (v: boolean) => void
  /**
   * @description 文件入口路由：非 PDF 跳过并提示；无待入库文件时单个 PDF 走单文件表单，
   * 其余情况（多个文件，或单文件态再次选入）并入批量队列。
   */
  intakePdfFiles: (files: ArrayLike<File>) => void
  /** 单文件表单手动编辑：写入字段并撤销对应「已自动提取」标记 */
  editPdfForm: (patch: Partial<FormState>) => void
  /** 队列行手动编辑：写入字段并撤销对应「已自动提取」标记 */
  editRow: (id: string, patch: Partial<FormState>) => void
  /** 移除队列行：已排队任务一并撤销（提取中 / 已完成的行由泵消费时自然落空） */
  removeRow: (id: string) => void
  /** 重新提取失败行（重新入队并回到 queued） */
  retryRow: (id: string) => void
  /** 一次更新整批结果，保留失败、重复和未参与提交的行。 */
  applyResults: (results: Map<string, BulkAddResult>) => void
  /** 等待指定行的摘要识别落定（提交前不丢可识别的摘要；泵保证每个任务必有终态） */
  drainAbstracts: (ids: string[]) => Promise<void>
}

/**
 * @description 添加页会话状态（页签形态、批量队列与录入草稿；跨页面切换常驻）。
 */
export const useAddStore = create<AddStore>((set, get) => ({
  mode: 'pdf',
  setMode: mode => set({ mode }),

  /* ---------- 网页入库面板 ---------- */
  webInput: '',
  webPhase: 'idle',
  webError: '',
  webForm: EMPTY_FORM,
  webPdfUrl: '',
  webAttachments: [],
  webDownloadPdf: null,
  webBusy: false,
  setWebInput: v => set({ webInput: v }),
  fetchWebMeta: async (raw) => {
    const text = raw.trim()
    if (!text)
      return
    set({
      webPhase: 'fetching',
      webError: '',
      webPdfUrl: '',
      webAttachments: [],
      webDownloadPdf: null,
    })
    try {
      const meta = await window.api.fetchWebMetadata(text)
      set({
        webForm: {
          ...EMPTY_FORM,
          ...patchFromMeta(meta),
        },
        webPdfUrl: meta.pdfUrl ?? '',
        webAttachments: meta.attachments ?? [],
        webDownloadPdf: null,
        webPhase: 'ready',
      })
    }
    catch (e) {
      set({
        webError: String((e as Error)?.message ?? e),
        webPhase: 'idle',
      })
    }
  },
  editWebForm: patch => set(st => ({
    webForm: {
      ...st.webForm,
      ...patch,
    },
  })),
  setWebBusy: v => set({ webBusy: v }),
  setWebDownloadPdf: v => set({ webDownloadPdf: v }),
  resetWeb: () =>
    set({
      webInput: '',
      webPhase: 'idle',
      webError: '',
      webForm: EMPTY_FORM,
      webPdfUrl: '',
      webAttachments: [],
      webDownloadPdf: null,
      webBusy: false,
    }),

  /* ---------- PDF 单文件 ---------- */
  pdf: null,
  pdfState: 'idle',
  pdfError: '',
  pdfForm: EMPTY_FORM,
  pdfAutoFields: new Set<keyof FormState>(),
  pdfBusy: false,
  setPdfBusy: v => set({ pdfBusy: v }),
  clearPdf: () => {
    singleRun += 1
    set({
      pdf: null,
      pdfState: 'idle',
      pdfError: '',
      pdfForm: EMPTY_FORM,
      pdfAutoFields: new Set(),
    })
  },
  resetPdfSingle: () => {
    singleRun += 1
    set({
      pdf: null,
      pdfState: 'idle',
      pdfError: '',
      pdfForm: EMPTY_FORM,
      pdfAutoFields: new Set(),
      pdfBusy: false,
    })
  },

  /* ---------- PDF 队列 ---------- */
  rows: [],
  submitting: false,
  setSubmitting: v => set({ submitting: v }),
  intakePdfFiles: (files) => {
    const all = Array.from(files ?? [])
    const pdfs = all.filter(f => /\.pdf$/i.test(f.name))
    const skipped = all.length - pdfs.length
    if (skipped > 0)
      toast.error(`已跳过 ${skipped} 个非 PDF 文件`)
    if (!pdfs.length)
      return
    const st = get()
    if (!st.pdf && !st.rows.length && pdfs.length === 1) {
      void handleSingle(pdfs[0])
      return
    }
    // 单文件态持有文件时改入队列模式：原文件与已填内容并入队列行（在途预填回调按代号失效）；
    // 提取已失败的单文件不再重跑注定失败的提取，直接以 failed 行并入（保留已填内容）
    const carried
      = st.pdf
        ? {
            id: newRowId(),
            name: st.pdf.name,
            path: st.pdf.path,
            file: st.pdf.file,
            form: st.pdfForm,
            autoFields: new Set(st.pdfAutoFields),
            status: (st.pdfState === 'failed'
              ? 'failed'
              : 'queued') as QueueRowStatus,
            error: st.pdfState === 'failed'
              ? st.pdfError
              : undefined,
          }
        : null
    if (st.pdf) {
      singleRun += 1
      set({
        pdf: null,
        pdfState: 'idle',
        pdfError: '',
        pdfForm: EMPTY_FORM,
        pdfAutoFields: new Set(),
      })
    }
    const newRows: QueueRow[] = []
    const tasks: MetaTask[] = []
    if (carried) {
      newRows.push({
        id: carried.id,
        name: carried.name,
        path: carried.path,
        status: carried.status,
        error: carried.error,
        form: carried.form,
        autoFields: carried.autoFields,
      })
      if (carried.status === 'queued') {
        tasks.push({ id: carried.id, path: carried.path, file: carried.file })
      }
    }
    for (const f of pdfs) {
      const id = newRowId()
      const path = window.api.pathForFile(f)
      newRows.push({
        id,
        name: f.name,
        path,
        status: 'queued',
        form: EMPTY_FORM,
        autoFields: new Set<keyof FormState>(),
      })
      tasks.push({ id, path, file: f })
    }
    set(s => ({
      rows: [
        ...s.rows,
        ...newRows,
      ],
    }))
    metaQueue.push(...tasks)
    for (const task of tasks) metaFiles.set(task.id, { path: task.path, file: task.file })
    void pumpMeta()
  },
  editPdfForm: patch =>
    set((st) => {
      const nextAuto = new Set(st.pdfAutoFields)
      for (const k of Object.keys(patch) as Array<keyof FormState>) nextAuto.delete(k)
      return {
        pdfForm: {
          ...st.pdfForm,
          ...patch,
        },
        pdfAutoFields: nextAuto,
      }
    }),
  editRow: (id, patch) =>
    set(st => ({
      rows: st.rows.map((r) => {
        if (r.id !== id)
          return r
        const nextAuto = new Set(r.autoFields)
        for (const k of Object.keys(patch) as Array<keyof FormState>) nextAuto.delete(k)
        return {
          ...r,
          form: {
            ...r.form,
            ...patch,
          },
          autoFields: nextAuto,
        }
      }),
    })),
  removeRow: (id) => {
    const i = metaQueue.findIndex(t => t.id === id)
    if (i >= 0)
      metaQueue.splice(i, 1)
    const j = abstractQueue.findIndex(t => t.id === id)
    if (j >= 0)
      abstractQueue.splice(j, 1)
    metaFiles.delete(id)
    set(st => ({
      rows: st.rows.filter(r => r.id !== id),
    }))
  },
  retryRow: (id) => {
    const source = metaFiles.get(id)
    if (!source)
      return
    metaQueue.push({ id, path: source.path, file: source.file })
    set(st => ({
      rows: st.rows.map(r =>
        r.id === id
          ? { ...r, status: 'queued', error: undefined }
          : r,
      ),
    }))
    void pumpMeta()
  },
  applyResults: (results) => {
    for (const [id, result] of results) {
      if (result.status === 'added')
        metaFiles.delete(id)
    }
    set(st => ({
      rows: st.rows.flatMap((row): QueueRow[] => {
        const result = results.get(row.id)
        if (!result)
          return [row]
        if (result.status === 'added')
          return []
        return [
          result.status === 'duplicate'
            ? { ...row, dup: true, submitError: undefined }
            : { ...row, submitError: result.error },
        ]
      }),
    }))
  },
  drainAbstracts: async (ids) => {
    for (;;) {
      const pending = get().rows.some(r => ids.includes(r.id) && r.abstractBusy)
      if (!pending)
        return
      await new Promise(res => setTimeout(res, 250))
    }
  },
}))

/**
 * 单文件表单预填：只填空字段（空值不覆盖、已填字段一律不动），实际填入字段记入 autoFields。
 * @description 经 getState 即时读当前表单，异步先后到达的两次预填（元数据提取与摘要检测）互不丢字段。
 * @param patch 待预填字段（空串视为无值）。
 */
function fillPdfFromExtract(patch: Partial<FormState>): void {
  const cur = useAddStore.getState().pdfForm
  const { next, filled } = mergeEmpty(cur, patch)
  if (!filled.length)
    return
  useAddStore.setState(st => ({
    pdfForm: next,
    pdfAutoFields: new Set([
      ...st.pdfAutoFields,
      ...filled,
    ]),
  }))
}

/**
 * 单文件态处理：登记源文件，本地元数据提取与引擎摘要检测并行预填表单。
 * @description 回调按 singleRun 代号失效：切队列或清空后的在途预填不写入已重置的表单。
 * @param file 用户选入的 PDF 文件。
 */
async function handleSingle(file: File): Promise<void> {
  const run = ++singleRun
  const path = window.api.pathForFile(file)
  useAddStore.setState({
    pdf: { name: file.name, path, file },
    pdfState: 'extracting',
    pdfError: '',
  })
  // 摘要检测（通用提取引擎：首页版面推理，只填空字段）；引擎忙/超时/未检出静默——摘要仍可手填
  void window.api
    .extractAbstract(path)
    .then((r) => {
      if (run !== singleRun)
        return
      if (r?.abstract)
        fillPdfFromExtract({ abstract: r.abstract })
    })
    .catch(() => {
      /* 静默：摘要非必填 */
    })
  try {
    const meta = await extractPdfMeta(file)
    if (run !== singleRun)
      return
    fillPdfFromExtract(patchFromPdfMeta(meta))
    useAddStore.setState({ pdfState: 'idle' })
  }
  catch (e) {
    if (run !== singleRun)
      return
    useAddStore.setState({
      pdfState: 'failed',
      pdfError: String((e as Error)?.message ?? e),
    })
  }
}

/**
 * @description 摘要识别泵：顺序消费 abstractQueue（主进程引擎逐篇推理），只填空字段；失败静默（摘要非必填）。
 */
async function pumpAbstract(): Promise<void> {
  if (pumpingAbstract)
    return
  pumpingAbstract = true
  try {
    for (;;) {
      const task = abstractQueue.shift()
      if (!task)
        break
      try {
        const r = await window.api.extractAbstract(task.path)
        const abstract = r?.abstract
        if (abstract) {
          useAddStore.setState(st => ({
            rows: st.rows.map((row) => {
              if (row.id !== task.id)
                return row
              const { next, filled } = mergeEmpty(row.form, { abstract })
              return {
                ...row,
                form: next,
                autoFields: new Set([
                  ...row.autoFields,
                  ...filled,
                ]),
              }
            }),
          }))
        }
      }
      catch {
        /* 静默：摘要非必填 */
      }
      useAddStore.setState(st => ({
        rows: st.rows.map(row => (row.id === task.id
          ? { ...row, abstractBusy: false }
          : row)),
      }))
    }
  }
  finally {
    pumpingAbstract = false
  }
}

/**
 * @description 元数据提取泵：顺序消费 metaQueue（pdf.js 本地提取），就绪行转交摘要识别泵；失败行标记后不参与提交。
 */
async function pumpMeta(): Promise<void> {
  if (pumpingMeta)
    return
  pumpingMeta = true
  try {
    for (;;) {
      const task = metaQueue.shift()
      if (!task)
        break
      useAddStore.setState(st => ({
        rows: st.rows.map(r => (r.id === task.id
          ? { ...r, status: 'extracting' }
          : r)),
      }))
      try {
        const meta = await extractPdfMeta(task.file)
        useAddStore.setState(st => ({
          rows: st.rows.map((r) => {
            if (r.id !== task.id)
              return r
            const { next, filled } = mergeEmpty(r.form, patchFromPdfMeta(meta))
            return {
              ...r,
              status: 'ready',
              form: next,
              autoFields: new Set([
                ...r.autoFields,
                ...filled,
              ]),
              abstractBusy: true,
            }
          }),
        }))
        abstractQueue.push({ id: task.id, path: task.path })
        void pumpAbstract()
      }
      catch (e) {
        useAddStore.setState(st => ({
          rows: st.rows.map(r =>
            r.id === task.id
              ? {
                  ...r,
                  status: 'failed',
                  error: String((e as Error)?.message ?? e),
                }
              : r,
          ),
        }))
      }
    }
  }
  finally {
    pumpingMeta = false
  }
}
