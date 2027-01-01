/**
 * @description 高级搜索内联面板（全源通用）：多字段条件行（联合搜索）/ 排序 / 分类多选（仅 arXiv 消费）/ 日期区间。
 * 受控组件：筛选值由父级持有（store.filters），改动即回调；条件在搜索提交时生效，面板本身不触发检索。
 * 各源按能力表（shared/search/net/capabilities）消费 filters；面板据此展示当前来源会忽略或近似执行的维度。
 */

import type React from 'react'
import { Button } from '@renderer/components/ui/Button'
import { Input, inputVariants } from '@renderer/components/ui/Input'
import PartialDateInput, { type PartialDateValue } from '@renderer/components/ui/PartialDateInput'
import Select from '@renderer/components/ui/Select'
import { SOURCE_LABEL } from '@renderer/features/search/net/lib/sources'
import { cn } from '@renderer/lib/cn'
import { useDismiss } from '@renderer/lib/useDismiss'
import { AdvancedPanel as skin } from '@renderer/themes/parts/search'
import { menuItemCls } from '@renderer/themes/shared/menu'
import Surface from '@renderer/themes/Surface'
import { ARXIV_CATEGORY_GROUPS } from '@shared/arxiv/taxonomy'
import { FIELD_OPTIONS, filtersKey, OP_OPTIONS, type SearchCondition, type SearchField, type SearchFilters, type SearchOperator, SORT_OPTIONS } from '@shared/search/filters'
import { type SearchCapability, type SearchSourceCapabilities, sourceCapabilities } from '@shared/search/net/capabilities'
import { Check, ChevronDown, FilterX, Plus, Search, X } from 'lucide-react'
import { useCallback, useRef, useState } from 'react'

const CATEGORY_POPOVER_CLS
  = `absolute left-0 top-full z-40 ${skin.CATEGORYPOPOVERCLS}`
const CATEGORY_OPTION_CLS = menuItemCls(false)
const OP_SELECT_OPTIONS = OP_OPTIONS.map(o => ({ value: o.v, label: o.label }))
const FIELD_SELECT_OPTIONS = FIELD_OPTIONS.map(o => ({ value: o.v, label: o.label }))
const SORT_SELECT_OPTIONS = SORT_OPTIONS.map(o => ({ value: o.v, label: o.label }))

/**
 * @description 能力项的人话说明：优先用近似/不支持的具体行为，缺省按执行方式兜底。
 * @param cap 能力项。
 * @returns 说明文本。
 */
function describeCapability(cap: SearchCapability): string {
  return cap.note ?? (cap.level === 'unsupported'
    ? '不支持'
    : '近似执行')
}

/**
 * @description 当前筛选下该源会忽略或近似执行的条目（只列已生效维度）。
 * @param caps 源能力描述。
 * @param filters 当前筛选。
 * @returns 说明片段列表（已去重）。
 */
function capabilityNotes(caps: SearchSourceCapabilities, filters: SearchFilters): string[] {
  const out: string[] = []
  const conds = filters.conditions ?? []
  for (const c of conds) {
    if (!c.text.trim())
      continue
    const cap = caps.fields[c.field]
    if (cap.level !== 'native') {
      const label = FIELD_OPTIONS.find(o => o.v === c.field)?.label ?? c.field
      out.push(`${label}：${describeCapability(cap)}`)
    }
  }
  for (let i = 1; i < conds.length; i++) {
    const c = conds[i]
    if (!c.text.trim())
      continue
    const op = c.op ?? 'AND'
    const cap = caps.operators[op]
    if (cap.level !== 'native')
      out.push(`${op}：${describeCapability(cap)}`)
  }
  if ((filters.categories?.length ?? 0) > 0 && caps.categories.level !== 'native') {
    out.push(`分类：${describeCapability(caps.categories)}`)
  }
  if ((filters.dateFrom || filters.dateTo) && caps.dateRange.level !== 'native') {
    out.push(`日期：${describeCapability(caps.dateRange)}`)
  }
  const sort = filters.sort ?? 'relevance'
  if (sort !== 'relevance' && caps.sorts[sort].level !== 'native') {
    const label = SORT_OPTIONS.find(o => o.v === sort)?.label ?? sort
    out.push(`${label}：${describeCapability(caps.sorts[sort])}`)
  }
  return [
    ...new Set(out),
  ]
}

/**
 * @description YYYY-MM-DD → 三段日期（PartialDateInput 值）；空值/缺段透传为空段。
 */
function toDate3(date: string | undefined): PartialDateValue {
  if (!date)
    return { year: '', month: '', day: '' }
  const seg = date.split('-')
  return { year: seg[0] ?? '', month: seg[1] ?? '', day: seg[2] ?? '' }
}

/**
 * @description 三段日期 → YYYY-MM-DD；年缺省 = 未设界，月日缺省留空（由 main 侧按端点方向补极值）。
 */
function fromDate3(v: PartialDateValue): string | undefined {
  if (!v.year)
    return undefined
  if (!v.month)
    return v.year
  if (!v.day)
    return `${v.year}-${v.month.padStart(2, '0')}`
  return `${v.year}-${v.month.padStart(2, '0')}-${v.day.padStart(2, '0')}`
}

/**
 * @description 分类多选弹层：大类分组 + 过滤；勾选即回调不关弹层。
 */
function CategoryPicker({
  selected,
  onChange,
}: {
  selected: string[]
  onChange: (next: string[]) => void
}) {
  const [open, setOpen] = useState(false)
  const [q, setQ] = useState('')
  const ref = useRef<HTMLDivElement | null>(null)
  const close = useCallback(() => setOpen(false), [])
  useDismiss(open, ref, close)
  const kw = q.trim().toLowerCase()
  const match = (code: string, name: string): boolean =>
    !kw || code.toLowerCase().includes(kw) || name.toLowerCase().includes(kw)

  return (
    <div className="relative" ref={ref}>
      <Button
        variant="ghost"
        type="button"
        className={cn(inputVariants({ size: 'field' }), 'cursor-pointer')}
        aria-label="分类过滤"
        aria-haspopup="listbox"
        aria-expanded={open ? 'true' : 'false'}
        onClick={() => setOpen(v => !v)}
      >
        分类
        {selected.length
          ? ` · ${selected.length}`
          : ''}
        <ChevronDown className={skin.ChevronDown} />
      </Button>
      {open
        ? (
            <div className={cn(CATEGORY_POPOVER_CLS, 'w-[20rem]', skin.container)} role="listbox" aria-label="分类过滤">
              <Surface variant="popover" />
              <Input
                className={cn('h-7', skin.Input)}
                value={q}
                onChange={e => setQ(e.target.value)}
                placeholder="过滤分类代码或名称…"
                aria-label="过滤分类"
              />
              <div className={cn('max-h-75 overflow-auto', skin.container2)}>
                {ARXIV_CATEGORY_GROUPS.map((grp) => {
                  const items = grp.items.filter(c => match(c.code, c.name))
                  if (!items.length)
                    return null
                  return (
                    <div key={grp.arch}>
                      <div className={cn('sticky top-0', skin.panel)}>
                        {grp.arch}
                        {' '}
                        ·
                        {grp.label}
                      </div>
                      {items.map((c) => {
                        const on = selected.includes(c.code)
                        return (
                          <Button
                            variant="ghost"
                            key={c.code}
                            type="button"
                            role="option"
                            aria-selected={on}
                            className={cn(CATEGORY_OPTION_CLS, skin.action, on && skin.action2)}
                            onClick={() =>
                              onChange(on
                                ? selected.filter(s => s !== c.code)
                                : [...selected, c.code])}
                          >
                            <span className="w-3.5 flex-none">
                              {on
                                ? <Check size={13} />
                                : null}
                            </span>
                            <span className={cn('flex-none', skin.label)}>{c.code}</span>
                            <span className={skin.secondary}>{c.name}</span>
                          </Button>
                        )
                      })}
                    </div>
                  )
                })}
                {!ARXIV_CATEGORY_GROUPS.some(grp => grp.items.some(c => match(c.code, c.name)))
                  ? (
                      <p className={skin.secondary2}>无匹配分类</p>
                    )
                  : null}
              </div>
              {selected.length
                ? (
                    <Button
                      variant="ghost"
                      size="sm"
                      type="button"
                      className={cn('w-full justify-center', skin.action3)}
                      onClick={() => onChange([])}
                    >
                      <X />
                      清除已选
                      {' '}
                      {selected.length}
                      {' '}
                      项
                    </Button>
                  )
                : null}
            </div>
          )
        : null}
    </div>
  )
}

export default function AdvancedPanel({
  filters,
  onChange,
  sourceIds,
  sourceSelector,
  onClose,
  onSubmit,
}: {
  filters: SearchFilters
  onChange: (next: SearchFilters) => void
  /** 当前参与检索的源 id（单源模式为具体源；「全部」为启用集） */
  sourceIds: string[]
  sourceSelector: React.ReactNode
  onClose: () => void
  onSubmit: () => void
}) {
  const conds = filters.conditions ?? []
  // 分类仅 arXiv 消费；聚合模式隐藏该控件（保持单源模式下的可见性约定）
  const showCategories = sourceIds.length === 1 && sourceIds[0] === 'arxiv'
  // 同一条降解说明合并同源展示（如「OpenAlex、Crossref：OR 按 AND 合并」）
  const notes = (() => {
    const byText = new Map<string, string[]>()
    for (const id of sourceIds) {
      const caps = sourceCapabilities(id)
      if (!caps)
        continue
      const parts = capabilityNotes(caps, filters)
      if (!parts.length)
        continue
      const text = parts.join('、')
      const labels = byText.get(text) ?? []
      labels.push(SOURCE_LABEL[id] ?? id)
      byText.set(text, labels)
    }
    return [...byText].map(([text, labels]) => ({ key: text, text: `${labels.join('、')} · ${text}` }))
  })()
  /** 写回条件行数组（空数组落 undefined = 无条件行） */
  const setConds = (next: SearchCondition[]) =>
    onChange({
      ...filters,
      conditions: next.length ? next : undefined,
    })
  /** 替换第 i 行条件 */
  const patchCond = (i: number, patch: Partial<SearchCondition>) =>
    setConds(conds.map((r, j) => (j === i
      ? {
          ...r,
          ...patch,
        }
      : r)))
  const from3 = toDate3(filters.dateFrom)
  const to3 = toDate3(filters.dateTo)
  const conditionOccurrences = new Map<string, number>()
  return (
    <div
      className={cn('flex flex-col', skin.container3)}
      onKeyDown={(event) => {
        if (event.key === 'Enter' && !event.defaultPrevented && event.target instanceof HTMLInputElement) {
          event.preventDefault()
          onSubmit()
        }
      }}
    >
      <div className={cn('flex min-w-0 items-center justify-between', skin.pb2)}>
        <div className={cn('flex min-w-0 items-center', skin.container4)}>
          <span className={cn('shrink-0', skin.label2)}>高级检索</span>
          {sourceSelector}
        </div>
        <Button
          variant="ghost"
          type="button"
          size="icon"
          className="flex-none"
          aria-label="收起高级检索"
          title="收起高级检索"
          onClick={onClose}
        >
          <X />
        </Button>
      </div>
      {conds.map((c, i) => {
        const identity = JSON.stringify([
          c.field,
          c.op ?? 'AND',
        ])
        const occurrence = conditionOccurrences.get(identity) ?? 0
        conditionOccurrences.set(identity, occurrence + 1)
        return (
          <div key={`${identity}-${occurrence}`} className={cn('flex items-center', skin.container5)}>
            {i > 0
              ? (
                  <div className="w-21.5 flex-none">
                    <Select
                      ariaLabel="连接词"
                      value={c.op ?? 'AND'}
                      options={OP_SELECT_OPTIONS}
                      onChange={v => patchCond(i, { op: v as SearchOperator })}
                    />
                  </div>
                )
              : null}
            <div className="w-28 flex-none">
              <Select
                ariaLabel="字段限定"
                value={c.field}
                options={FIELD_SELECT_OPTIONS}
                onChange={v => patchCond(i, { field: v as SearchField })}
              />
            </div>
            <Input
              className="min-w-0 flex-1"
              value={c.text}
              onChange={e => patchCond(i, { text: e.target.value })}
              placeholder="关键词…"
              aria-label={`条件 ${i + 1} 关键词`}
            />
            <Button
              variant="ghost"
              type="button"
              size="icon"
              className="flex-none"
              aria-label="删除条件"
              title="删除条件"
              onClick={() => setConds(conds.filter((_, j) => j !== i))}
            >
              <X />
            </Button>
          </div>
        )
      })}
      <div className={cn('flex flex-wrap items-center', skin.container5)}>
        <Button
          variant="ghost"
          type="button"
          className={skin.ButtonBorderDashed}
          onClick={() => setConds([
            ...conds,
            { field: 'all', text: '', op: 'AND' },
          ])}
        >
          <Plus />
          添加条件
        </Button>
        <Select
          ariaLabel="排序"
          value={filters.sort ?? 'relevance'}
          options={SORT_SELECT_OPTIONS}
          onChange={v => onChange({
            ...filters,
            sort: v === 'relevance'
              ? undefined
              : (v as SearchFilters['sort']),
          })}
        />
        {showCategories
          ? (
              <CategoryPicker
                selected={filters.categories ?? []}
                onChange={next => onChange({
                  ...filters,
                  categories: next.length ? next : undefined,
                })}
              />
            )
          : null}
        <div className={cn('flex items-center', skin.container6)} role="group" aria-label="提交日期区间">
          <div className="w-29.5">
            <PartialDateInput
              value={from3}
              ariaLabel="起始日期"
              onChange={v => onChange({
                ...filters,
                dateFrom: fromDate3(v),
              })}
            />
          </div>
          <span className={skin.hint}>~</span>
          <div className="w-29.5">
            <PartialDateInput
              value={to3}
              ariaLabel="截止日期"
              onChange={v => onChange({
                ...filters,
                dateTo: fromDate3(v),
              })}
            />
          </div>
        </div>
        {filtersKey(filters)
          ? (
              <Button
                variant="ghost"
                type="button"
                className={skin.action4}
                onClick={() => onChange({})}
              >
                <FilterX />
                清除筛选
              </Button>
            )
          : null}
      </div>
      {notes.length
        ? (
            <div className={cn('flex flex-col', skin.divBorderT)}>
              {notes.map(n => (
                <span key={n.key}>{n.text}</span>
              ))}
            </div>
          )
        : null}
      <div className={cn('flex justify-end', skin.divBorderT2)}>
        <Button
          type="button"
          size="lg"
          className={skin.action5}
          onClick={onSubmit}
        >
          <Search />
          搜索论文
        </Button>
      </div>
    </div>
  )
}
