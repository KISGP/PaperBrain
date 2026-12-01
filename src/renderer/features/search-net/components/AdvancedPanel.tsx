import type { SearchCapability, SearchSourceCapabilities } from '@shared/search-net/capabilities'
// 高级搜索内联面板（全源通用）：多字段条件行（联合搜索）/ 排序 / 分类多选（仅 arXiv 消费）/ 日期区间。
// 受控组件：筛选值由父级持有（store.filters），改动即回调；条件在搜索提交时生效，面板本身不触发检索。
// 各源按能力表（shared/search-net/capabilities）消费 filters；面板据此展示当前来源会忽略或近似执行的维度。
import type React from 'react'
import type { SearchCondition, SearchField, SearchFilters, SearchOperator } from '../../../../shared/arxiv/domain'
import type { PartialDateValue } from '@/components/ui/PartialDateInput'
import {

  sourceCapabilities,
} from '@shared/search-net/capabilities'
import { Check, ChevronDown, Plus, Search, X } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/Button'
import PartialDateInput from '@/components/ui/PartialDateInput'
import { cn } from '@/lib/cn'
import { menuItemCls } from '@/styles/menu'
import {
  FIELD_OPTIONS,
  filtersKey,
  OP_OPTIONS,

  SORT_OPTIONS,
} from '../../../../shared/arxiv/domain'
import { ARXIV_CATEGORY_GROUPS } from '../../../../shared/arxiv/taxonomy'
import { SEARCH_SOURCES } from '../lib/sources'

const BTN
  = 'flex h-8 cursor-pointer items-center gap-1 rounded-md border border-panel-border bg-panel px-2 text-base text-text hover:border-accent-line'
const POPOVER
  = 'absolute left-0 top-full z-40 mt-1 rounded-lg border border-panel-border bg-panel p-1 shadow-pb-float'
const OPT_ROW = menuItemCls(false)
const COND_INPUT
  = 'h-8 min-w-0 flex-1 rounded-md border border-panel-border bg-panel px-2 text-base text-text outline-none placeholder:text-faint focus:border-accent'
const DEL_BTN
  = 'flex h-8 w-8 flex-none cursor-pointer items-center justify-center rounded-md border-0 bg-transparent p-0 text-muted hover:bg-hover hover:text-text'
const ADD_BTN
  = 'flex h-8 cursor-pointer items-center gap-1 rounded-md border border-dashed border-panel-border bg-transparent px-2 text-base text-muted hover:border-accent-line hover:text-text'

/**
 * @description 源 id → 显示名（降级说明用；与注册表同源）。
 */
const SOURCE_LABEL: Record<string, string> = Object.fromEntries(SEARCH_SOURCES.map(d => [d.id, d.label]))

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
 * @description popover 开合的外点/Esc 关闭监听。
 * @param open 是否展开。
 * @param ref 根元素引用（外点判定边界）。
 * @param close 关闭回调（须为稳定引用，如 useCallback 包装的 setState）。
 */
function useDismiss(open: boolean, ref: React.RefObject<HTMLElement | null>, close: () => void) {
  useEffect(() => {
    if (!open)
      return
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node))
        close()
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape')
        close()
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open, ref, close])
}

/**
 * @description 单选下拉（按钮 + 浮层选项列表）。
 */
function PopSelect({
  ariaLabel,
  value,
  options,
  onChange,
}: {
  ariaLabel: string
  value: string
  options: { v: string, label: string }[]
  onChange: (v: string) => void
}) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement | null>(null)
  const close = useCallback(() => setOpen(false), [])
  useDismiss(open, ref, close)
  const cur = options.find(o => o.v === value)
  return (
    <div className="relative" ref={ref}>
      <Button
        variant="ghost"
        type="button"
        className={BTN}
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open ? 'true' : 'false'}
        onClick={() => setOpen(v => !v)}
      >
        {cur?.label ?? value}
        <ChevronDown size={13} className="text-muted" />
      </Button>
      {open
        ? (
            <div className={cn(POPOVER, 'min-w-[8.25rem]')} role="listbox" aria-label={ariaLabel}>
              {options.map((o) => {
                const on = o.v === value
                return (
                  <Button
                    variant="ghost"
                    key={o.v}
                    type="button"
                    role="option"
                    aria-selected={on}
                    className={cn(OPT_ROW, on && 'bg-hover font-medium')}
                    onClick={() => {
                      onChange(o.v)
                      close()
                    }}
                  >
                    <span className="flex-1">{o.label}</span>
                    {on
                      ? <Check size={13} className="text-primary" />
                      : null}
                  </Button>
                )
              })}
            </div>
          )
        : null}
    </div>
  )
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
        className={BTN}
        aria-label="分类过滤"
        aria-haspopup="listbox"
        aria-expanded={open ? 'true' : 'false'}
        onClick={() => setOpen(v => !v)}
      >
        分类
        {selected.length
          ? ` · ${selected.length}`
          : ''}
        <ChevronDown size={13} className="text-muted" />
      </Button>
      {open
        ? (
            <div className={`${POPOVER} w-[20rem] p-2`} role="listbox" aria-label="分类过滤">
              <input
                className="mb-1.5 h-7 w-full rounded-md border border-panel-border bg-panel px-2 text-base text-text outline-none placeholder:text-faint focus:border-accent"
                value={q}
                onChange={e => setQ(e.target.value)}
                placeholder="过滤分类代码或名称…"
                aria-label="过滤分类"
              />
              <div className="max-h-[18.75rem] overflow-auto pr-0.5">
                {ARXIV_CATEGORY_GROUPS.map((grp) => {
                  const items = grp.items.filter(c => match(c.code, c.name))
                  if (!items.length)
                    return null
                  return (
                    <div key={grp.arch}>
                      <div className="sticky top-0 bg-panel px-1 py-1 text-xs text-faint">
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
                            className={cn(OPT_ROW, 'py-[0.25rem]', on && 'text-primary')}
                            onClick={() =>
                              onChange(on
                                ? selected.filter(s => s !== c.code)
                                : [...selected, c.code])}
                          >
                            <span className="w-[0.875rem] flex-none">
                              {on
                                ? <Check size={13} />
                                : null}
                            </span>
                            <span className="flex-none font-medium">{c.code}</span>
                            <span className="truncate text-muted">{c.name}</span>
                          </Button>
                        )
                      })}
                    </div>
                  )
                })}
                {!ARXIV_CATEGORY_GROUPS.some(grp => grp.items.some(c => match(c.code, c.name)))
                  ? (
                      <p className="px-1 py-2 text-base text-muted">无匹配分类</p>
                    )
                  : null}
              </div>
              {selected.length
                ? (
                    <Button
                      variant="ghost"
                      type="button"
                      className="mt-1 flex w-full cursor-pointer items-center justify-center gap-1 rounded-md border-0 bg-transparent px-2 py-1.25 text-sm text-muted hover:bg-hover hover:text-text"
                      onClick={() => onChange([])}
                    >
                      <X size={12} />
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
      className="mx-0.5 flex flex-col gap-2 rounded-xl border border-panel-border bg-panel px-3 py-3 shadow-sm"
      onKeyDown={(event) => {
        if (event.key === 'Enter' && !event.defaultPrevented && event.target instanceof HTMLInputElement) {
          event.preventDefault()
          onSubmit()
        }
      }}
    >
      <div className="flex min-w-0 items-center justify-between gap-3 border-b border-hairline pb-2">
        <div className="flex min-w-0 items-center gap-2">
          <span className="shrink-0 text-sm font-medium text-text">高级检索</span>
          {sourceSelector}
        </div>
        <Button
          variant="ghost"
          type="button"
          className="flex h-8 w-8 flex-none items-center justify-center rounded-md border-0 bg-transparent p-0 text-muted hover:bg-hover hover:text-text"
          aria-label="收起高级检索"
          title="收起高级检索"
          onClick={onClose}
        >
          <X size={16} />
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
          <div key={`${identity}-${occurrence}`} className="flex items-center gap-1.5">
            {i > 0
              ? (
                  <div className="w-[5.375rem] flex-none">
                    <PopSelect
                      ariaLabel="连接词"
                      value={c.op ?? 'AND'}
                      options={OP_OPTIONS}
                      onChange={v => patchCond(i, { op: v as SearchOperator })}
                    />
                  </div>
                )
              : null}
            <div className="w-[7rem] flex-none">
              <PopSelect
                ariaLabel="字段限定"
                value={c.field}
                options={FIELD_OPTIONS}
                onChange={v => patchCond(i, { field: v as SearchField })}
              />
            </div>
            <input
              className={COND_INPUT}
              value={c.text}
              onChange={e => patchCond(i, { text: e.target.value })}
              placeholder="关键词…"
              aria-label={`条件 ${i + 1} 关键词`}
            />
            <Button
              variant="ghost"
              type="button"
              className={DEL_BTN}
              aria-label="删除条件"
              title="删除条件"
              onClick={() => setConds(conds.filter((_, j) => j !== i))}
            >
              <X size={13} />
            </Button>
          </div>
        )
      })}
      <div className="flex flex-wrap items-center gap-1.5">
        <Button
          variant="ghost"
          type="button"
          className={ADD_BTN}
          onClick={() => setConds([
            ...conds,
            { field: 'all', text: '', op: 'AND' },
          ])}
        >
          <Plus size={13} />
          添加条件
        </Button>
        <PopSelect
          ariaLabel="排序"
          value={filters.sort ?? 'relevance'}
          options={SORT_OPTIONS}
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
        <div className="flex items-center gap-1" role="group" aria-label="提交日期区间">
          <div className="w-[7.375rem]">
            <PartialDateInput
              value={from3}
              ariaLabel="起始日期"
              onChange={v => onChange({
                ...filters,
                dateFrom: fromDate3(v),
              })}
            />
          </div>
          <span className="text-base text-faint">~</span>
          <div className="w-[7.375rem]">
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
                className="ml-auto h-8 cursor-pointer rounded-md border-0 bg-transparent px-2 text-base text-muted hover:bg-hover hover:text-text"
                onClick={() => onChange({})}
              >
                清除筛选
              </Button>
            )
          : null}
      </div>
      {notes.length
        ? (
            <div className="mt-0.5 flex flex-col gap-0.5 border-t border-hairline pt-1.5 text-sm leading-[1.5] text-faint">
              {notes.map(n => (
                <span key={n.key}>{n.text}</span>
              ))}
            </div>
          )
        : null}
      <div className="flex justify-end border-t border-hairline pt-2">
        <Button
          variant="ghost"
          type="button"
          className="flex h-9 items-center gap-2 rounded-full bg-accent px-4 text-sm font-medium text-white hover:bg-accent/90 hover:text-white active:bg-accent/80"
          onClick={onSubmit}
        >
          <Search size={15} />
          搜索论文
        </Button>
      </div>
    </div>
  )
}
