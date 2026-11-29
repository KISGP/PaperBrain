import type { Paper, Venue } from '@shared/types'
// 条目信息编辑弹窗：修改元数据（标题/作者/出版日期/出处/DOI/链接/摘要），保存走 patchPaper。
// 注释不在表单内：Inspector 已有注释区内联编辑，同一字段不做第二入口。
import type React from 'react'
import { authorsText, normalizeAuthors } from '@shared/lib/paperOrder'
import { useState } from 'react'
import { Button } from '@/components/ui/Button'
import ModalShell from '@/components/ui/ModalShell'
import PartialDateInput from '@/components/ui/PartialDateInput'
import { OVERLAY_Z } from '@/styles/overlayZ'
import VenueCombobox from '../../components/VenueCombobox'

const INPUT_CLS
  = 'h-9 w-full rounded-md border border-panel-border bg-panel px-2.5 text-base text-text outline-none placeholder:text-faint focus:border-accent'
const TEXTAREA_CLS
  = 'w-full resize-y rounded-md border border-panel-border bg-panel px-2.5 py-2 text-base leading-relaxed text-text outline-none placeholder:text-faint focus:border-accent'
const LABEL_CLS = 'mb-1 block text-sm font-medium text-muted'

interface EditFormState {
  title: string
  authors: string
  year: string
  month: string
  day: string
  venue: string
  doi: string
  url: string
  abstract: string
}

/**
 * @description 从论文行初始化表单：authors 数组拼回逗号分隔文本，月/日补零显示，其余字符串直取。
 *  摘要单独注入（重字段在详情载荷上，不在列表行）。
 */
function formOf(p: Paper, abstract: string | null | undefined): EditFormState {
  return {
    title: p.title || '',
    authors: authorsText(p),
    year: p.year != null
      ? String(p.year)
      : '',
    month: p.month != null
      ? String(p.month).padStart(2, '0')
      : '',
    day: p.day != null
      ? String(p.day).padStart(2, '0')
      : '',
    venue: p.venue || '',
    doi: p.doi || '',
    url: p.url || '',
    abstract: abstract || '',
  }
}

export default function EditPaperDialog({
  paper,
  abstract,
  venues,
  onPatch,
  onClose,
}: {
  paper: Paper
  /** 摘要现值（详情载荷）；编辑后经 patchPaper 回写 */
  abstract?: string | null
  venues: Venue[]
  onPatch: (id: string, patch: Partial<Paper>) => void
  onClose: () => void
}) {
  const [form, setForm] = useState<EditFormState>(() => formOf(paper, abstract))

  const set
    = (key: keyof EditFormState) =>
      (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
        setForm(prev => ({ ...prev, [key]: e.target.value }))
      }

  /**
   * @description 保存：与添加页同一套转换（authors 拆分、year 非法置 null、空串置 null 清空字段、
   *  月日仅在合法且有序时落库）；update_paper 的 patch 契约允许文本字段 null（落库置 NULL），
   *  renderer 的 Paper 类型未标注。
   */
  const save = () => {
    const title = form.title.trim()
    if (!title)
      return
    const year = Number(form.year)
    const month = Number(form.month)
    const day = Number(form.day)
    const hasMonth = form.month !== '' && month >= 1 && month <= 12
    onPatch(paper.id, {
      title,
      authors: normalizeAuthors(form.authors),
      year: Number.isFinite(year) && year > 0
        ? year
        : null,
      month: hasMonth ? month : null,
      day: hasMonth && form.day !== '' && day >= 1 && day <= 31
        ? day
        : null,
      venue: form.venue.trim() || null,
      abstract: form.abstract.trim() || null,
      doi: form.doi.trim() || null,
      url: form.url.trim() || null,
    } as Partial<Paper>)
    onClose()
  }

  return (
    <ModalShell
      z={OVERLAY_Z.modal}
      onDismiss={onClose}
      dismissOnBackdrop
      escClose
      ariaLabelledBy="edit-paper-title"
      panelClassName="flex max-h-[85vh] w-[32.5rem] flex-col"
    >
      <div className="flex-none px-5 pb-1 pt-4 text-md font-semibold text-text" id="edit-paper-title">
        编辑信息
      </div>
      <form
        className="flex min-h-0 flex-1 flex-col gap-3.5 overflow-y-auto px-5 py-3"
        noValidate
        onSubmit={(e) => {
          e.preventDefault()
          save()
        }}
      >
        <div>
          <label className={LABEL_CLS} htmlFor="edit-title">
            标题
            <span className="text-accent"> *</span>
          </label>
          <input
            id="edit-title"
            className={INPUT_CLS}
            value={form.title}
            onChange={set('title')}
            autoFocus
          />
        </div>
        <div>
          <label className={LABEL_CLS} htmlFor="edit-authors">
            作者
          </label>
          <input
            id="edit-authors"
            className={INPUT_CLS}
            value={form.authors}
            onChange={set('authors')}
            placeholder="逗号分隔，如 Ada Lovelace, Alan Turing"
          />
        </div>
        <div>
          <label className={LABEL_CLS} htmlFor="edit-date">
            出版日期
          </label>
          <PartialDateInput
            idPrefix="edit"
            value={{ year: form.year, month: form.month, day: form.day }}
            onChange={d => setForm(prev => ({
              ...prev,
              year: d.year,
              month: d.month,
              day: d.day,
            }))}
          />
        </div>
        <div>
          <label className={LABEL_CLS} htmlFor="edit-venue">
            出处 / 期刊
          </label>
          <VenueCombobox
            id="edit-venue"
            value={form.venue}
            venues={venues}
            onChange={name => setForm(prev => ({ ...prev, venue: name }))}
            placeholder="输入筛选，或输入新名字新建"
          />
        </div>
        <div>
          <label className={LABEL_CLS} htmlFor="edit-doi">
            DOI
          </label>
          <input id="edit-doi" className={INPUT_CLS} value={form.doi} onChange={set('doi')} />
        </div>
        <div>
          <label className={LABEL_CLS} htmlFor="edit-url">
            链接
          </label>
          <input
            id="edit-url"
            className={INPUT_CLS}
            value={form.url}
            onChange={set('url')}
            placeholder="论文主页 / 出版社页面"
          />
        </div>
        <div>
          <label className={LABEL_CLS} htmlFor="edit-abstract">
            摘要
          </label>
          <textarea
            id="edit-abstract"
            className={TEXTAREA_CLS}
            value={form.abstract}
            onChange={set('abstract')}
            rows={5}
          />
        </div>
        <div className="flex flex-none justify-end gap-2 pt-1">
          <Button
            variant="outline"
            type="button"
            className="cursor-pointer rounded-md border border-chipborder bg-transparent px-3 py-1.25 text-sm text-text hover:bg-hover active:bg-active"
            onClick={onClose}
          >
            取消
          </Button>
          <Button
            variant="default"
            type="submit"
            className="cursor-pointer rounded-md border border-transparent bg-primary px-3 py-1.25 text-sm font-medium text-primary-text hover:opacity-90 disabled:cursor-default disabled:opacity-50"
            disabled={!form.title.trim()}
          >
            保存
          </Button>
        </div>
      </form>
    </ModalShell>
  )
}
