// PDF 入库面板：本地 PDF 文件入库，单文件走表单确认，多文件进批量队列审阅。页面为双栏工作台：
// 左侧文件入口与表单/队列，右侧常驻预览卡承载摘要与唯一提交入口（单文件=入库 / 队列=全部入库）。
// 状态与提取泵常驻 features/add/store.ts（切视图不丢、提取不中断）；本组件只留文件入口 UI、
// 选中行与入库编排（add_paper / 挂附件 / 自动下载）。
import type React from 'react'
import type { FormState } from '../lib/form'
import { paperPatchOf } from '@shared/lib/paperForm'
import { useQueryClient } from '@tanstack/react-query'
import { FileText, Plus, X } from 'lucide-react'
import { useCallback, useRef, useState } from 'react'
import toast from 'react-hot-toast'
import { useApp } from '@/app/hooks/useApp'
import { Button } from '@/components/ui/Button'
import { cn } from '@/lib/cn'
import { attachmentSourcesFromPaths } from '@/lib/ipc'
import { startPdfDownload } from '@/store/pdfDownload'
import { arxivIdFromUrl } from '../../../../shared/arxiv/domain'
import { useAddStore } from '../store/index'
import { PaperFields } from './fields'
import QueuePanel from './QueuePanel'

/**
 * @description 选中行状态码（显示文案与色档由 STATUS_LABEL/STATUS_TONE 单点派生）。
 */
type PdfRowStatus = 'dup' | 'submitError' | 'failed' | 'extracting' | 'queued' | 'abstracting' | 'ready'

/**
 * @description 状态码 → 预览卡状态小字。
 */
const STATUS_LABEL: Record<PdfRowStatus, string> = {
  dup: '已在库',
  submitError: '入库失败',
  failed: '提取失败',
  extracting: '提取中…',
  queued: '排队中…',
  abstracting: '摘要识别中…',
  ready: '',
}

/**
 * @description 状态码 → 小字色档（danger 红字，faint 弱化，none 不显示）。
 */
const STATUS_TONE: Record<PdfRowStatus, 'faint' | 'danger' | 'none'> = {
  dup: 'faint',
  submitError: 'danger',
  failed: 'danger',
  extracting: 'faint',
  queued: 'faint',
  abstracting: 'faint',
  ready: 'none',
}

/**
 * @description 表单日期三段的显示文本；全空返回空字符串。
 * @param form 表单状态。
 * @returns 形如 2025-03-14 的日期文本。
 */
function dateText(form: Pick<FormState, 'year' | 'month' | 'day'>): string {
  return [form.year, form.month, form.day].filter(Boolean).join('-')
}

export default function PdfPanel() {
  const { addPaper, settings } = useApp()
  const qc = useQueryClient()
  const pdf = useAddStore(s => s.pdf)
  const pdfState = useAddStore(s => s.pdfState)
  const pdfError = useAddStore(s => s.pdfError)
  const pdfForm = useAddStore(s => s.pdfForm)
  const pdfAutoFields = useAddStore(s => s.pdfAutoFields)
  const pdfBusy = useAddStore(s => s.pdfBusy)
  const rows = useAddStore(s => s.rows)
  const submitting = useAddStore(s => s.submitting)
  /** 队列右卡预览的选中行；行被移除后回落到首个可入库行 */
  const [selectedRowId, setSelectedRowId] = useState<string | null>(null)

  const [dragOver, setDragOver] = useState(false)
  const dragDepthRef = useRef(0)
  const fileInputRef = useRef<HTMLInputElement | null>(null)

  /**
   * @description 入库（单文件表单）：title 必填 → add_paper（后端查重）→ 挂 PDF。
   *  无 PDF 且文章 URL 指向 arXiv 时沿用全局自动下载设置；成功后清空连续录入。
   */
  const submit = useCallback(async () => {
    const st = useAddStore.getState()
    const title = st.pdfForm.title.trim()
    if (!title || st.pdfBusy)
      return
    st.setPdfBusy(true)
    const res = await addPaper(paperPatchOf(st.pdfForm))
    if (res.duplicate) {
      toast('已在库')
      st.setPdfBusy(false)
      return
    }
    if (res.error || !res.paper) {
      toast.error(res.error ?? '入库失败')
      st.setPdfBusy(false)
      return
    }
    const pid = res.paper.id
    const arxivId = arxivIdFromUrl(res.paper.url ?? '')
    if (st.pdf?.path) {
      try {
        const att = await window.api.attachFile(pid, attachmentSourcesFromPaths([st.pdf.path]))
        if (att.skipped?.length) {
          toast.error(`PDF 未挂载：${att.skipped[0]?.reason ?? '未知原因'}`)
        }
      }
      catch (e) {
        toast.error(`附件挂载失败，可稍后在 Inspector 拖拽补挂：${String((e as Error)?.message ?? e)}`)
      }
    }
    else if (settings.autoDownloadPdf && arxivId) {
      // 后台下载 arXiv PDF，进度由全局下载事件反馈
      void startPdfDownload({ paperId: pid, arxivId }).then((r) => {
        if (r.status === 'done') {
          void qc.invalidateQueries({
            queryKey: ['papers'],
          })
          toast.success('PDF 已下载')
        }
        else if (r.status === 'failed') {
          toast.error(`PDF 下载失败：${r.message}`)
        }
      })
    }
    toast.success('已入库')
    useAddStore.getState().resetPdfSingle()
  }, [addPaper, settings, qc])

  /**
   * @description 全部入库：逐行 add_paper（后端查重，命中标记「已在库」跳过）→ 挂附件 → 成功行即时移除。
   *  失败行保留可重试；提交前等待可识别摘要落定。
   */
  const submitAll = useCallback(async () => {
    const st = useAddStore.getState()
    if (st.submitting)
      return
    const targets = st.rows.filter(r => r.status === 'ready' && !r.dup && r.form.title.trim())
    if (!targets.length)
      return
    st.setSubmitting(true)
    await st.drainAbstracts(targets.map(t => t.id))
    let ok = 0
    for (const row of targets) {
      // 逐行提交前复核行仍在队列：drainAbstracts 等待期用户可移除，快照里的行不能照单全收
      if (!useAddStore.getState().rows.some(r => r.id === row.id))
        continue
      const res = await addPaper(paperPatchOf(row.form))
      if (res.duplicate) {
        useAddStore.getState().patchRow(row.id, { dup: true })
        continue
      }
      if (res.error || !res.paper) {
        useAddStore.getState().patchRow(row.id, { submitError: res.error ?? '入库失败' })
        continue
      }
      try {
        const att = await window.api.attachFile(res.paper.id, attachmentSourcesFromPaths([row.path]))
        if (att.skipped?.length) {
          toast.error(`《${row.form.title.trim()}》PDF 未挂载：${att.skipped[0]?.reason ?? '未知原因'}`)
        }
      }
      catch (e) {
        toast.error(
          `《${row.form.title.trim()}》附件挂载失败，可稍后在 Inspector 拖拽补挂：${String((e as Error)?.message ?? e)}`,
        )
      }
      useAddStore.getState().dropRow(row.id)
      ok += 1
    }
    if (ok > 0)
      toast.success(`已入库 ${ok} 篇`)
    useAddStore.getState().setSubmitting(false)
  }, [addPaper])

  const dragHandlers = {
    onDragEnter: (e: React.DragEvent) => {
      e.preventDefault()
      dragDepthRef.current += 1
      setDragOver(true)
    },
    onDragOver: (e: React.DragEvent) => e.preventDefault(),
    onDragLeave: (e: React.DragEvent) => {
      e.preventDefault()
      dragDepthRef.current -= 1
      if (dragDepthRef.current <= 0) {
        dragDepthRef.current = 0
        setDragOver(false)
      }
    },
    onDrop: (e: React.DragEvent) => {
      e.preventDefault()
      dragDepthRef.current = 0
      setDragOver(false)
      useAddStore.getState().intakePdfFiles(e.dataTransfer.files ?? [])
    },
  }

  const inQueue = rows.length > 0
  const extracting = rows.some(r => r.status === 'queued' || r.status === 'extracting')
  const submittable = rows.filter(r => r.status === 'ready' && !r.dup && r.form.title.trim())
  const missing = rows.filter(r => r.status === 'ready' && !r.dup && !r.form.title.trim()).length
  const failed = rows.filter(r => r.status === 'failed').length
  const abstracting = rows.filter(r => r.abstractBusy).length
  const titleReady = pdfForm.title.trim() !== ''
  const actionDisabled = inQueue
    ? extracting || submitting || submittable.length === 0
    : !titleReady || pdfBusy
  const actionHint = inQueue
    ? extracting
      ? '提取中，完成后可入库…'
      : missing > 0
        ? `${missing} 篇缺标题，补齐后一并入库`
        : ''
    : !titleReady
        ? '填写标题后可入库'
        : ''
  const actionFootnote
    = inQueue && (failed > 0 || abstracting > 0)
      ? `${failed > 0
        ? `${failed} 篇提取失败，不参与入库；`
        : ''}${
        abstracting > 0
          ? `${abstracting} 篇摘要识别中，提交前会等待完成`
          : ''
      }`
      : ''
  const selectedRow
    = rows.find(row => row.id === selectedRowId)
      ?? rows.find(row => row.status === 'ready' && !row.dup)
      ?? rows[0]
  const selectedStatus = selectedRow
    ? selectedRow.dup
      ? 'dup'
      : selectedRow.submitError
        ? 'submitError'
        : selectedRow.status === 'failed'
          ? 'failed'
          : selectedRow.status === 'extracting'
            ? 'extracting'
            : selectedRow.status === 'queued'
              ? 'queued'
              : selectedRow.abstractBusy
                ? 'abstracting'
                : 'ready'
    : null

  return (
    <div className="flex items-start gap-6 @max-[45rem]:flex-col @max-[45rem]:items-stretch">
      <div className="flex min-w-0 flex-1 flex-col gap-4">
        {/* 入口区：空态为紧凑拖放条，已选态为文件栏，队列态为追加条；三者同为拖放目标 */}
        <div {...dragHandlers}>
          {inQueue
            ? (
                <div
                  className={cn(
                    'flex items-center justify-between gap-3 rounded-lg border-2 border-dashed px-4 py-2.5 transition-colors',
                    dragOver ? 'border-accent bg-hover' : 'border-panel-border',
                  )}
                >
                  <span className="text-sm text-muted">
                    继续拖入 PDF 追加队列，或
                    <Button
                      variant="link"
                      type="button"
                      className="mx-1 cursor-pointer border-0 bg-transparent p-0 text-accent hover:underline"
                      onClick={() => fileInputRef.current?.click()}
                    >
                      选择文件
                    </Button>
                  </span>
                  <span className="flex-none text-sm text-faint">
                    {rows.length}
                    {' '}
                    个文件
                  </span>
                </div>
              )
            : pdf
              ? (
                  <div
                    className={cn(
                      'flex items-center gap-2.5 rounded-md border bg-panel px-3 py-2 transition-colors',
                      dragOver ? 'border-accent bg-hover' : 'border-panel-border',
                    )}
                  >
                    <FileText size={18} className="flex-none text-accent" />
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-sm font-medium text-text">{pdf.name}</div>
                      <div className="mt-0.5 text-xs text-muted">
                        {pdfState === 'extracting'
                          ? '正在提取元数据…'
                          : pdfState === 'failed'
                            ? `提取失败：${pdfError}（可直接手填，文件仍会在入库时挂载）`
                            : '已解析元数据；入库时自动复制进附件夹'}
                      </div>
                    </div>
                    <Button
                      variant="ghost"
                      type="button"
                      className="flex h-7 w-7 flex-none cursor-pointer items-center justify-center rounded-md border-0 bg-transparent text-muted hover:bg-hover hover:text-text"
                      onClick={() => useAddStore.getState().clearPdf()}
                      aria-label="移除 PDF"
                      title="移除"
                    >
                      <X size={15} />
                    </Button>
                  </div>
                )
              : (
                  <div
                    className={cn(
                      'rounded-lg border-2 border-dashed px-4 py-3 text-center transition-colors',
                      dragOver ? 'border-accent bg-hover' : 'border-panel-border',
                    )}
                  >
                    <div className="text-base text-text">
                      拖拽 PDF 到此处（可多选），或
                      <Button
                        variant="link"
                        type="button"
                        className="mx-1 cursor-pointer border-0 bg-transparent p-0 text-accent hover:underline"
                        onClick={() => fileInputRef.current?.click()}
                      >
                        选择文件
                      </Button>
                    </div>
                    <div className="text-sm text-faint">
                      自动提取标题 / 作者 / DOI / 摘要，确认后入库；多个文件进入批量队列
                    </div>
                  </div>
                )}
          <input
            ref={fileInputRef}
            type="file"
            accept=".pdf,application/pdf"
            multiple
            className="hidden"
            onChange={(e) => {
              useAddStore.getState().intakePdfFiles(e.target.files ?? [])
              e.target.value = ''
            }}
          />
        </div>

        {inQueue
          ? (
              <QueuePanel
                rows={rows}
                selectedId={selectedRow?.id}
                onSelect={setSelectedRowId}
                onEdit={(id, patch) => useAddStore.getState().editRow(id, patch)}
                onRemove={id => useAddStore.getState().removeRow(id)}
                onRetry={id => useAddStore.getState().retryRow(id)}
              />
            )
          : (
              <form
                noValidate
                onSubmit={(e) => {
                  e.preventDefault()
                  void submit()
                }}
              >
                <PaperFields
                  idPrefix="add"
                  layout="grid"
                  form={pdfForm}
                  autoFields={pdfAutoFields}
                  onEdit={patch => useAddStore.getState().editPdfForm(patch)}
                />
              </form>
            )}
      </div>

      <aside className="sticky top-12 flex w-78 flex-none flex-col gap-3 rounded-lg border border-panel-border bg-panel-soft p-3.5 @max-[45rem]:static @max-[45rem]:w-full">
        <span className="text-sm font-semibold text-muted">
          {inQueue ? '选中行预览' : '入库预览'}
        </span>
        {inQueue
          ? (
              <>
                <div className="flex flex-col gap-1">
                  <div className="text-base font-semibold leading-snug text-text">
                    {selectedRow?.form.title.trim() || '标题为空'}
                  </div>
                  <div className="text-sm leading-6 text-muted">
                    {selectedRow?.form.authors || '作者未填写'}
                  </div>
                </div>
                <div className="h-px bg-hairline" />
                <div className="flex items-center gap-2 text-sm text-text">
                  <FileText size={14} className="flex-none text-accent" />
                  <span className="min-w-0 flex-1 truncate">{selectedRow?.name ?? '—'}</span>
                </div>
                {selectedStatus && selectedStatus !== 'ready'
                  ? (
                      <span
                        className={cn(
                          'text-sm',
                          STATUS_TONE[selectedStatus] === 'danger'
                            ? 'text-danger-text'
                            : 'text-faint',
                        )}
                      >
                        {STATUS_LABEL[selectedStatus]}
                      </span>
                    )
                  : null}
              </>
            )
          : (
              <>
                <div className="flex flex-col gap-1">
                  <div
                    className={cn(
                      'text-lg font-semibold leading-snug',
                      titleReady ? 'text-text' : 'text-faint',
                    )}
                  >
                    {titleReady ? pdfForm.title : '（标题为空）'}
                  </div>
                  <div className="text-sm leading-6 text-muted">
                    {pdfForm.authors || '作者未填写'}
                    <br />
                    {[
                      pdfForm.venue,
                      dateText(pdfForm),
                    ].filter(Boolean).join(' · ') || '出处未填写'}
                  </div>
                </div>
                <div className="h-px bg-hairline" />
                <div className="flex items-center gap-2 text-sm text-text">
                  <FileText size={14} className="flex-none text-accent" />
                  <span className="min-w-0 flex-1 truncate">{pdf ? pdf.name : '未选择 PDF'}</span>
                </div>
                {pdf
                  ? (
                      <p className="m-0 text-xs leading-5 text-faint">入库时 PDF 自动复制进附件夹。</p>
                    )
                  : null}
              </>
            )}
        {actionHint
          ? <p className="m-0 text-xs leading-5 text-faint">{actionHint}</p>
          : null}
        {actionFootnote
          ? (
              <p className="m-0 text-xs leading-5 text-faint">{actionFootnote}</p>
            )
          : null}
        <Button
          type="button"
          size="lg"
          className="w-full"
          disabled={actionDisabled}
          onClick={() => (inQueue
            ? void submitAll()
            : void submit())}
        >
          <Plus size={15} />
          {inQueue
            ? submitting
              ? '入库中…'
              : `全部入库（${submittable.length}）`
            : pdfBusy
              ? '入库中…'
              : '入库'}
        </Button>
      </aside>
    </div>
  )
}
