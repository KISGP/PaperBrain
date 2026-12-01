import type { FormState } from '../lib/form'
import type { QueueRow } from '../store/index'
import { ChevronDown, ChevronRight, FileText, X } from 'lucide-react'
// 批量队列审阅（展示组件）：整个队列一张卡，行间 hairline 分隔；收起态显示标题行内编辑 +
// 文件名 / 作者 / 状态小字，展开态进入紧凑属性行（无标题字段，标题由行头编辑）。
// 提交入口在 PdfPanel 的吸底动作条（唯一提交点）；行状态与提取编排由 features/add/store.ts 持有。
import { useState } from 'react'
import { Button } from '@/components/ui/Button'
import { cn } from '@/lib/cn'
import { PROP_FIELD_CLS } from '@/styles/formField'
import { PaperFields } from './fields'

/**
 * @description 行状态小字：按显著度取最高优先级的一项（已在库 / 入库失败 / 提取失败 > 提取中 > 排队中 > 摘要识别中）。
 */
function StatusChip({ row }: { row: QueueRow }) {
  if (row.dup)
    return <span className="flex-none text-faint">已在库</span>
  if (row.submitError) {
    return (
      <span className="flex-none text-danger-text" title={row.submitError}>
        入库失败
      </span>
    )
  }
  if (row.status === 'failed') {
    return (
      <span className="flex-none text-danger-text" title={row.error ?? ''}>
        提取失败
      </span>
    )
  }
  if (row.status === 'extracting')
    return <span className="flex-none">提取中…</span>
  if (row.status === 'queued')
    return <span className="flex-none">排队中…</span>
  if (row.abstractBusy)
    return <span className="flex-none">摘要识别中…</span>
  return null
}

/**
 * @description 单个队列行：收起态标题行内编辑 + 元信息小字；展开态全字段属性行编辑。
 *  点击行切换右侧预览卡选中的行，选中态用浅蓝底色标记。
 */
function QueueRowItem({
  row,
  expanded,
  selected,
  onToggle,
  onSelect,
  onEdit,
  onRemove,
  onRetry,
}: {
  row: QueueRow
  expanded: boolean
  selected: boolean
  onToggle: () => void
  onSelect: () => void
  onEdit: (patch: Partial<FormState>) => void
  onRemove: () => void
  onRetry: () => void
}) {
  return (
    <div>
      <div
        className={cn(
          'flex cursor-pointer items-start gap-1.5 py-1.5 pl-1.5 pr-2 transition-colors',
          selected ? 'bg-blue-soft' : 'hover:bg-hover',
        )}
        onClick={onSelect}
      >
        <Button
          variant="ghost"
          type="button"
          className="mt-1 flex h-6 w-6 flex-none cursor-pointer items-center justify-center rounded-md border-0 bg-transparent text-faint hover:bg-hover hover:text-text"
          onClick={onToggle}
          aria-label={expanded ? '收起' : '展开全部字段'}
          aria-expanded={expanded}
        >
          {expanded
            ? <ChevronDown size={15} />
            : <ChevronRight size={15} />}
        </Button>
        <FileText
          size={16}
          className={cn('mt-2 flex-none', row.status === 'failed'
            ? 'text-faint'
            : 'text-accent')}
        />
        <div className="min-w-0 flex-1">
          <input
            className={cn(
              PROP_FIELD_CLS,
              'py-1 font-medium',
              row.status === 'failed' && 'cursor-default text-faint',
            )}
            value={row.form.title}
            placeholder={row.status === 'failed'
              ? '提取失败'
              : row.status === 'ready'
                ? '标题（必填）'
                : '提取中…'}
            disabled={row.status === 'failed'}
            onChange={e => onEdit({ title: e.target.value })}
          />
          <div className="flex items-center gap-1 px-2 text-xs text-faint">
            <span className="max-w-[45%] flex-none truncate">{row.name}</span>
            {row.form.authors
              ? (
                  <>
                    <span className="flex-none">·</span>
                    <span className="truncate">{row.form.authors}</span>
                  </>
                )
              : null}
            <span className="ml-auto flex items-center gap-1 pl-2">
              <StatusChip row={row} />
            </span>
          </div>
        </div>
        {row.status === 'failed'
          ? (
              <Button
                variant="ghost"
                type="button"
                className="mt-1 flex h-7 flex-none cursor-pointer items-center rounded-md border-0 bg-transparent px-1.5 text-sm text-muted hover:bg-hover hover:text-text"
                onClick={onRetry}
                title="重新提取"
              >
                重试
              </Button>
            )
          : null}
        <Button
          variant="ghost"
          type="button"
          className="mt-1 flex h-7 w-7 flex-none cursor-pointer items-center justify-center rounded-md border-0 bg-transparent text-muted hover:bg-hover hover:text-text"
          onClick={onRemove}
          aria-label="移除该文件"
          title="移除"
        >
          <X size={15} />
        </Button>
      </div>
      {expanded
        ? (
            <div className="divide-y divide-hairline border-t border-hairline">
              <PaperFields
                idPrefix={row.id}
                layout="row"
                form={row.form}
                autoFields={row.autoFields}
                onEdit={onEdit}
              />
            </div>
          )
        : null}
    </div>
  )
}

/**
 * @description 批量队列审阅面板（展示组件）：单卡行式列表；状态在 features/add/store.ts，提交入口在 PdfPanel 的右侧预览卡。
 */
export default function QueuePanel({
  rows,
  selectedId,
  onSelect,
  onEdit,
  onRemove,
  onRetry,
}: {
  rows: QueueRow[]
  selectedId?: string
  onSelect: (id: string) => void
  onEdit: (id: string, patch: Partial<FormState>) => void
  onRemove: (id: string) => void
  onRetry: (id: string) => void
}) {
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set())
  const toggle = (id: string) =>
    setExpanded((prev) => {
      const next = new Set(prev)
      if (next.has(id))
        next.delete(id)
      else next.add(id)
      return next
    })

  return (
    <div className="divide-y divide-hairline overflow-hidden rounded-lg border border-panel-border bg-panel">
      {rows.map(row => (
        <QueueRowItem
          key={row.id}
          row={row}
          expanded={expanded.has(row.id)}
          selected={selectedId === row.id}
          onToggle={() => toggle(row.id)}
          onSelect={() => onSelect(row.id)}
          onEdit={patch => onEdit(row.id, patch)}
          onRemove={() => onRemove(row.id)}
          onRetry={() => onRetry(row.id)}
        />
      ))}
    </div>
  )
}
