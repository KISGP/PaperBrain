import type { FormState } from '../lib/form'
import { paperPatchOf } from '@shared/lib/paperForm'
import { useQueryClient } from '@tanstack/react-query'
import { Globe, Paperclip, Plus } from 'lucide-react'
// 网页入库面板：粘贴文章页链接或 DOI，经本地转换器服务（translator-server）抓取元数据
// （卷期页预填），确认后入库。页面为双栏工作台：左侧链接输入与元数据表单，右侧常驻预览卡
// 承载附件清单、本次下载开关与唯一提交入口。抓取不属于本地 PDF 提取，字段永远没有「已自动提取」
// 标记。状态常驻 features/add/store.ts（切视图不丢）；idle 有词时按钮=抓取（等效回车），
// ready 按 title 门控入库。
import { useCallback } from 'react'
import toast from 'react-hot-toast'
import { useApp } from '@/app/hooks/useApp'
import { Button } from '@/components/ui/Button'
import Switch from '@/components/ui/Switch'
import { cn } from '@/lib/cn'
import { isImeComposing } from '@/lib/imeGuard'
import { startPdfDownload } from '@/store/pdfDownload'
import { useAddStore } from '../store/index'
import { PaperFields } from './fields'

/**
 * @description 网页抓取不属于本地 PDF 提取，预览字段永远没有「已自动提取」标记。
 */
const NO_AUTO_FIELDS: ReadonlySet<keyof FormState> = new Set()

export default function WebPanel() {
  const { addPaper, settings } = useApp()
  const qc = useQueryClient()
  const input = useAddStore(s => s.webInput)
  const phase = useAddStore(s => s.webPhase)
  const error = useAddStore(s => s.webError)
  const form = useAddStore(s => s.webForm)
  const busy = useAddStore(s => s.webBusy)
  const attachments = useAddStore(s => s.webAttachments)
  const pdfUrl = useAddStore(s => s.webPdfUrl)
  const downloadPdfState = useAddStore(s => s.webDownloadPdf)
  /** 本次入库是否下载 PDF：单条开关未动（null）时跟随设置页 autoDownloadPdf */
  const wantDownload = downloadPdfState ?? Boolean(settings.autoDownloadPdf)

  /** 入库：add_paper（后端查重）→ 设置开启且有 PDF 直链时后台下载 → 清空连续录入 */
  const submit = useCallback(async () => {
    const st = useAddStore.getState()
    if (!st.webForm.title.trim() || st.webBusy)
      return
    st.setWebBusy(true)
    const res = await addPaper(paperPatchOf(st.webForm))
    if (res.duplicate) {
      toast('已在库')
      st.setWebBusy(false)
      return
    }
    if (res.error || !res.paper) {
      toast.error(res.error ?? '入库失败')
      st.setWebBusy(false)
      return
    }
    if ((st.webDownloadPdf ?? Boolean(settings.autoDownloadPdf)) && st.webPdfUrl) {
      // 后台直链下载，进度由全局下载事件反馈；失败只提示，不回滚入库
      void startPdfDownload({
        paperId: res.paper.id,
        url: st.webPdfUrl,
        name: st.webForm.title.trim(),
      }).then((r) => {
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
    useAddStore.getState().resetWeb()
  }, [addPaper, settings, qc])

  /** 预览卡点击：ready=提交入库；idle 有词=抓取（等效回车）；其余态禁用不响应 */
  const onAction = () => {
    if (phase === 'ready') {
      void submit()
    }
    else if (input.trim()) {
      void useAddStore.getState().fetchWebMeta(input)
    }
  }
  const titleReady = form.title.trim() !== ''
  const actionDisabled
    = phase === 'fetching' || busy || (phase === 'ready'
      ? !titleReady
      : input.trim() === '')
  const actionLabel = busy
    ? '入库中…'
    : phase === 'fetching'
      ? '抓取中…'
      : phase === 'ready'
        ? '入库'
        : input.trim()
          ? '抓取元数据'
          : '入库'

  return (
    <div className="flex items-start gap-6 @max-[45rem]:flex-col @max-[45rem]:items-stretch">
      <div className="flex min-w-0 flex-1 flex-col gap-3">
        <div
          className={cn(
            'flex h-10 items-center gap-2.5 rounded-md border bg-panel px-3 transition-colors',
            error
              ? 'border-danger'
              : 'border-panel-border focus-within:border-accent',
          )}
        >
          <Globe size={15} className="flex-none text-faint" />
          <input
            className="h-full w-full border-0 bg-transparent text-base text-text outline-none placeholder:text-faint disabled:text-faint"
            value={input}
            placeholder="粘贴文章页链接或 DOI，如 https://…"
            onChange={e => useAddStore.getState().setWebInput(e.target.value)}
            onPaste={(e) => {
              const text = e.clipboardData.getData('text')
              if (!text.trim())
                return
              e.preventDefault()
              useAddStore.getState().setWebInput(text)
              void useAddStore.getState().fetchWebMeta(text)
            }}
            onKeyDown={(e) => {
              if (isImeComposing(e))
                return
              if (e.key === 'Enter') {
                e.preventDefault()
                void useAddStore.getState().fetchWebMeta(input)
              }
            }}
            disabled={phase === 'fetching'}
            aria-label="网页链接或 DOI"
          />
        </div>
        {phase === 'fetching'
          ? (
              <div className="text-sm text-muted">正在抓取网页元数据…</div>
            )
          : error
            ? (
                <div className="text-sm text-danger-text">{error}</div>
              )
            : (
                <div className="text-sm text-faint">
                  支持 OpenReview 论坛 / PDF 页、期刊 / 会议 / arXiv 等预印本网页及 DOI；粘贴后自动抓取，回车等效
                </div>
              )}

        {phase === 'ready'
          ? (
              <form
                className="mt-1"
                noValidate
                onSubmit={(e) => {
                  e.preventDefault()
                  void submit()
                }}
              >
                <PaperFields
                  idPrefix="web"
                  layout="grid"
                  form={form}
                  autoFields={NO_AUTO_FIELDS}
                  onEdit={patch => useAddStore.getState().editWebForm(patch)}
                />
              </form>
            )
          : null}
      </div>

      <aside className="sticky top-12 flex w-78 flex-none flex-col gap-3 rounded-lg border border-panel-border bg-panel-soft p-3.5 @max-[45rem]:static @max-[45rem]:w-full">
        <span className="text-sm font-semibold text-muted">入库预览</span>
        {phase === 'ready'
          ? (
              <>
                <div className="flex flex-col gap-1">
                  <div className="text-base font-semibold leading-snug text-text">
                    {titleReady ? form.title : '（标题为空）'}
                  </div>
                  <div className="text-sm leading-6 text-muted">
                    {form.authors || '作者未填写'}
                    <br />
                    {[
                      form.venue,
                      [form.year, form.month, form.day].filter(Boolean).join('-'),
                    ]
                      .filter(Boolean)
                      .join(' · ') || '出处未填写'}
                  </div>
                  {form.doi
                    ? (
                        <div className="truncate text-xs text-faint" title={form.doi}>
                          DOI：
                          {form.doi}
                        </div>
                      )
                    : null}
                </div>
                <div className="h-px bg-hairline" />
                <div className="flex flex-col gap-1.5">
                  {attachments.length
                    ? (
                        attachments.map(attachment => (
                          <div
                            key={JSON.stringify([attachment.title, attachment.mimeType])}
                            className="flex items-center gap-2 text-sm text-text"
                          >
                            <Paperclip size={12} className="flex-none text-faint" />
                            <span className="min-w-0 flex-1 truncate">
                              {attachment.title || '附件'}
                            </span>
                            <span className="flex-none text-xs text-faint">
                              {attachment.mimeType || '未知类型'}
                            </span>
                          </div>
                        ))
                      )
                    : (
                        <div className="text-sm text-faint">未找到附件</div>
                      )}
                  {pdfUrl
                    ? (
                        <div className="mt-1 flex items-center gap-2.5">
                          <span className="text-sm text-muted">入库后下载 PDF</span>
                          <Switch
                            checked={wantDownload}
                            onChange={() => useAddStore.getState().setWebDownloadPdf(!wantDownload)}
                            label="入库后下载 PDF"
                          />
                        </div>
                      )
                    : null}
                </div>
              </>
            )
          : (
              <p className="m-0 text-sm leading-6 text-faint">
                {phase === 'fetching'
                  ? '正在抓取网页元数据，完成后在这里显示论文信息与附件。'
                  : error
                    ? '抓取失败，可修改链接后重试，或换用 DOI / arXiv ID。'
                    : '粘贴链接并抓取后，这里显示论文信息与附件。'}
              </p>
            )}
        {phase === 'ready' && !titleReady
          ? (
              <p className="m-0 text-xs leading-5 text-faint">填写标题后可入库</p>
            )
          : null}
        <Button
          type="button"
          size="lg"
          className="w-full"
          disabled={actionDisabled}
          onClick={onAction}
        >
          <Plus size={15} />
          {actionLabel}
        </Button>
      </aside>
    </div>
  )
}
