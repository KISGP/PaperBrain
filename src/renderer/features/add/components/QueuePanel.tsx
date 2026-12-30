/**
 * @description 批量队列审阅（展示组件）：整个队列一张卡，行间 hairline 分隔；收起态显示标题行内编辑 +
 * 文件名 / 作者 / 状态小字，展开态进入紧凑属性行（无标题字段，标题由行头编辑）。
 * 提交入口在 PdfPanel 的吸底动作条（唯一提交点）；行状态与提取编排由 features/add/store.ts 持有。
 */

import { Button } from '@renderer/components/ui/Button'
import { Input } from '@renderer/components/ui/Input'
import { PaperFields } from '@renderer/features/add/components/fields'
import { type FormState } from '@renderer/features/add/lib/form'
import { type QueueRow } from '@renderer/features/add/store'
import { cn } from '@renderer/lib/cn'
import { QueuePanel as skin } from '@renderer/themes/parts/add'
import { ChevronDown, ChevronRight, FileText, RefreshCw, X } from 'lucide-react'
import { useState } from 'react'

/**
 * @description 行状态小字：按显著度取最高优先级的一项（已在库 / 入库失败 / 提取失败 > 提取中 > 排队中 > 摘要识别中）。
 */
function StatusChip({ row }: { row: QueueRow }) {
  if (row.dup)
    return <span className={cn('flex-none', skin.hint)}>已在库</span>
  if (row.submitError) {
    return (
      <span className={cn('flex-none', skin.spanTextDangerText)} title={row.submitError}>
        入库失败
      </span>
    )
  }
  if (row.status === 'failed') {
    return (
      <span className={cn('flex-none', skin.spanTextDangerText)} title={row.error ?? ''}>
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
          'flex cursor-pointer items-start',
          skin.container,
          selected ? skin.divBgBlueSoft : skin.action,
        )}
        onClick={onSelect}
      >
        <Button
          variant="ghost"
          type="button"
          size="icon-xs"
          className={cn('flex-none', skin.action2)}
          onClick={onToggle}
          aria-label={expanded ? '收起' : '展开全部字段'}
          aria-expanded={expanded}
        >
          {expanded
            ? <ChevronDown />
            : <ChevronRight />}
        </Button>
        <FileText
          size={16}
          className={cn('flex-none', skin.FileText, row.status === 'failed'
            ? skin.FileText2
            : skin.FileText3)}
        />
        <div className="min-w-0 flex-1">
          <Input
            size="prop"
            className={cn(
              skin.Input,
              row.status === 'failed' && skin.Input2,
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
          <div className={cn('flex items-center', skin.hint2)}>
            <span className={cn('max-w-[45%] flex-none', skin.label)}>{row.name}</span>
            {row.form.authors
              ? (
                  <>
                    <span className="flex-none">·</span>
                    <span className={skin.label}>{row.form.authors}</span>
                  </>
                )
              : null}
            <span className={cn('flex items-center', skin.label2)}>
              <StatusChip row={row} />
            </span>
          </div>
        </div>
        {row.status === 'failed'
          ? (
              <Button
                variant="ghost"
                type="button"
                size="sm"
                className={cn('flex-none', skin.action3)}
                onClick={onRetry}
                title="重新提取"
              >
                <RefreshCw />
                重试
              </Button>
            )
          : null}
        <Button
          variant="ghost"
          type="button"
          size="icon-sm"
          className={cn('flex-none', skin.action2)}
          onClick={onRemove}
          aria-label="移除该文件"
          title="移除"
        >
          <X />
        </Button>
      </div>
      {expanded
        ? (
            <div className={skin.divBorderT}>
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
    <div className={cn('overflow-hidden', skin.container2)}>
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
