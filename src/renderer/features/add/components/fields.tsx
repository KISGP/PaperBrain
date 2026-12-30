/**
 * @description 论文表单字段组：同一组字段两种布局。grid = 单文件与网页就绪表单（标签在上、两列栅格，
 * 标题/作者/摘要/注释占整行）；row = 队列行展开态的紧凑属性行（提示并入标签行、不含标题——
 * 标题由队列行头行内编辑）。编辑统一经 onEdit 上报（视为手动修改，调用方清除对应「已自动提取」标记）；
 * 预填值直接来自 form，不经本组件。
 */

import type React from 'react'
import { useApp } from '@renderer/app/hooks/useApp'
import { Input, inputVariants } from '@renderer/components/ui/Input'
import PartialDateInput from '@renderer/components/ui/PartialDateInput'
import { Textarea } from '@renderer/components/ui/Textarea'
import { type FormState } from '@renderer/features/add/lib/form'
import VenueCombobox from '@renderer/features/papers/components/VenueCombobox'
import { cn } from '@renderer/lib/cn'
import { fields as skin } from '@renderer/themes/parts/add'

// row 布局值列的紧凑附加类：属性卡形态上收小上下内边距与字号
const PROP_COMPACT = skin.PROPCOMPACT

/**
 * @description 论文表单字段组属性布局：grid = 标签在上的两列栅格，row = 队列展开行（不含标题）。
 */
export type PaperFieldsLayout = 'grid' | 'row'

/**
 * @description 标签在上的栅格字段骨架：标签行（必填星、自动提取提示）在上，控件占满列宽。
 */
function GridField({
  htmlFor,
  label,
  required,
  auto,
  full,
  children,
}: {
  htmlFor: string
  label: string
  required?: boolean
  auto?: boolean
  full?: boolean
  children: React.ReactNode
}) {
  return (
    <div className={cn('flex min-w-0 flex-col', skin.container, full && 'col-span-2')}>
      <label htmlFor={htmlFor} className={skin.label}>
        {label}
        {required
          ? <span className={skin.accent}> *</span>
          : null}
        {auto
          ? (
              <span className={skin.hint}>已自动提取，请核对</span>
            )
          : null}
      </label>
      {children}
    </div>
  )
}

/**
 * @description 属性行骨架（row 布局）：标签列 + 值列，自动提取提示并入标签行。
 */
function PropRow({
  htmlFor,
  label,
  required,
  auto,
  start,
  children,
}: {
  htmlFor: string
  label: string
  required?: boolean
  auto?: boolean
  /** 值列为多行控件（textarea）时标签顶端与输入顶端对齐 */
  start?: boolean
  children: React.ReactNode
}) {
  return (
    <div
      className={cn(
        'grid grid-cols-[6rem_minmax(0,1fr)]',
        skin.container2,
        start ? 'items-start' : 'items-center',
      )}
    >
      <label htmlFor={htmlFor} className={cn(skin.label, start ? skin.label2 : skin.label3)}>
        {label}
        {required
          ? <span className={skin.accent}> *</span>
          : null}
        {auto
          ? (
              <span className={skin.spanFontNormal}>已提取，请核对</span>
            )
          : null}
      </label>
      <div className="min-w-0">{children}</div>
    </div>
  )
}

/**
 * @description 论文表单字段组，编辑统一经 onEdit 上报（视为手动修改，调用方清除对应「已自动提取」标记）；预填值直接来自 form，不经本组件。
 */
export function PaperFields({
  idPrefix,
  form,
  autoFields,
  onEdit,
  layout,
}: {
  idPrefix: string
  form: FormState
  autoFields: ReadonlySet<keyof FormState>
  onEdit: (patch: Partial<FormState>) => void
  layout: PaperFieldsLayout
}) {
  const { venues } = useApp()
  const set
    = (key: keyof FormState) =>
      (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
        const patch: Partial<FormState> = {}
        patch[key] = e.target.value
        onEdit(patch)
      }

  if (layout === 'grid') {
    return (
      <div className={cn('grid grid-cols-2', skin.container3)}>
        <GridField
          htmlFor={`${idPrefix}-title`}
          label="标题"
          required
          auto={autoFields.has('title')}
          full
        >
          <Input
            id={`${idPrefix}-title`}
            size="lg"
            value={form.title}
            onChange={set('title')}
            placeholder="论文标题（必填）"
          />
        </GridField>
        <GridField
          htmlFor={`${idPrefix}-authors`}
          label="作者"
          auto={autoFields.has('authors')}
          full
        >
          <Input
            id={`${idPrefix}-authors`}
            size="lg"
            value={form.authors}
            onChange={set('authors')}
            placeholder="逗号分隔，如 Ada Lovelace, Alan Turing"
          />
        </GridField>
        <GridField htmlFor={`${idPrefix}-date`} label="出版日期">
          <PartialDateInput
            idPrefix={idPrefix}
            value={{ year: form.year, month: form.month, day: form.day }}
            onChange={d => onEdit({ year: d.year, month: d.month, day: d.day })}
          />
        </GridField>
        <GridField htmlFor={`${idPrefix}-venue`} label="出处 / 期刊">
          <VenueCombobox
            id={`${idPrefix}-venue`}
            value={form.venue}
            venues={venues}
            onChange={name => onEdit({ venue: name })}
            placeholder="输入筛选已有出处，或输入新名字新建"
          />
        </GridField>
        <GridField htmlFor={`${idPrefix}-doi`} label="DOI" auto={autoFields.has('doi')}>
          <Input
            id={`${idPrefix}-doi`}
            size="lg"
            value={form.doi}
            onChange={set('doi')}
            placeholder="10.xxxx/xxxxx"
          />
        </GridField>
        <GridField htmlFor={`${idPrefix}-url`} label="链接">
          <Input
            id={`${idPrefix}-url`}
            size="lg"
            value={form.url}
            onChange={set('url')}
            placeholder="论文主页 / 出版社页面"
          />
        </GridField>
        <GridField
          htmlFor={`${idPrefix}-abstract`}
          label="摘要"
          auto={autoFields.has('abstract')}
          full
        >
          <Textarea
            id={`${idPrefix}-abstract`}
            size="lg"
            className={cn('min-h-0 resize-y', skin.Textarea)}
            value={form.abstract}
            onChange={set('abstract')}
            placeholder="论文摘要"
            rows={4}
          />
        </GridField>
        <GridField htmlFor={`${idPrefix}-comment`} label="注释" full>
          <Textarea
            id={`${idPrefix}-comment`}
            size="lg"
            className={cn('min-h-0 resize-y', skin.Textarea)}
            value={form.comment}
            onChange={set('comment')}
            placeholder="arXiv 注释（页数、录用信息等）或随手记"
            rows={2}
          />
        </GridField>
      </div>
    )
  }

  const row = (
    props: Omit<Parameters<typeof PropRow>[0], 'children'>,
    children: React.ReactNode,
  ) => <PropRow {...props}>{children}</PropRow>
  return (
    <>
      {row(
        {
          htmlFor: `${idPrefix}-authors`,
          label: '作者',
          auto: autoFields.has('authors'),
        },
        <Input
          id={`${idPrefix}-authors`}
          size="prop"
          className={PROP_COMPACT}
          value={form.authors}
          onChange={set('authors')}
          placeholder="逗号分隔，如 Ada Lovelace, Alan Turing"
        />,
      )}
      {row(
        { htmlFor: `${idPrefix}-date`, label: '出版日期' },
        <PartialDateInput
          idPrefix={idPrefix}
          value={{ year: form.year, month: form.month, day: form.day }}
          onChange={d => onEdit({ year: d.year, month: d.month, day: d.day })}
          className={cn(inputVariants({ size: 'prop' }), PROP_COMPACT, skin.PartialDateInput)}
        />,
      )}
      {row(
        { htmlFor: `${idPrefix}-venue`, label: '出处 / 期刊' },
        <VenueCombobox
          id={`${idPrefix}-venue`}
          value={form.venue}
          venues={venues}
          onChange={name => onEdit({ venue: name })}
          placeholder="输入筛选已有出处，或输入新名字新建"
          className={cn(inputVariants({ size: 'prop' }), PROP_COMPACT)}
        />,
      )}
      {row(
        {
          htmlFor: `${idPrefix}-doi`,
          label: 'DOI',
          auto: autoFields.has('doi'),
        },
        <Input
          id={`${idPrefix}-doi`}
          size="prop"
          className={PROP_COMPACT}
          value={form.doi}
          onChange={set('doi')}
          placeholder="10.xxxx/xxxxx"
        />,
      )}
      {row(
        { htmlFor: `${idPrefix}-url`, label: '链接' },
        <Input
          id={`${idPrefix}-url`}
          size="prop"
          className={PROP_COMPACT}
          value={form.url}
          onChange={set('url')}
          placeholder="论文主页 / 出版社页面"
        />,
      )}
      {row(
        {
          htmlFor: `${idPrefix}-abstract`,
          label: '摘要',
          auto: autoFields.has('abstract'),
          start: true,
        },
        <Textarea
          id={`${idPrefix}-abstract`}
          size="prop"
          className={cn(PROP_COMPACT, 'min-h-0 resize-y', skin.Textarea)}
          value={form.abstract}
          onChange={set('abstract')}
          placeholder="论文摘要"
          rows={3}
        />,
      )}
      {row(
        { htmlFor: `${idPrefix}-comment`, label: '注释', start: true },
        <Textarea
          id={`${idPrefix}-comment`}
          size="prop"
          className={cn(PROP_COMPACT, 'min-h-0 resize-y', skin.Textarea)}
          value={form.comment}
          onChange={set('comment')}
          placeholder="arXiv 注释（页数、录用信息等）或随手记"
          rows={2}
        />,
      )}
    </>
  )
}
