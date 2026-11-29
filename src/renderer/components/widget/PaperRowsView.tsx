import type { Paper } from '@shared/types'
// 论文行视图装配（分组/标签等子集视图共用）：窗口行构造、卡片/表格双形态切换、空态与
// react-window 装配一份实现——子集视图不再各持一份拷贝。
import type React from 'react'
import type { RowItem } from '@/features/papers/components/PaperListRow'
import type { PaperWindow } from '@/features/papers/hooks/usePaperWindow'
import { buildTagIndex } from '@shared/lib/paperOrder'
import { useMemo } from 'react'
import { List } from 'react-window'
import { useApp } from '@/app/hooks/useApp'
import ListPane from '@/features/papers/components/ListPane'
import PaperCardList from '@/features/papers/components/PaperCardList'
import { Row, ROW_HEIGHT } from '@/features/papers/components/PaperListRow'

// react-window 的 List 在 v2 中 props 泛型较重，这里按运行时用法使用
const ListAny = List as unknown as React.ComponentType<Record<string, unknown>>

/**
 * @description 论文子集视图主体：卡片/表格双形态 + 空态；行菜单动作由调用方注入。
 * @param win 子集窗口（调用方已按共享列配置排序）。
 * @param selId 选中论文 id。
 * @param onPaperClick 行点击（选中进 Inspector）。
 * @param onToggleGroup 行级进出分组回调。
 * @param onRemoveFromGroup 行级移出分组回调；只读视图不传。
 * @param emptyText 空态文案。
 * @param emptyAction 可选空态动作钮（文案 + 回调）。
 */
export default function PaperRowsView({
  win,
  selId,
  onPaperClick,
  onToggleGroup,
  onRemoveFromGroup,
  emptyText,
  emptyAction,
}: {
  win: PaperWindow
  selId: string | null
  onPaperClick: (id: string) => void
  onToggleGroup: (paper: Paper, groupId: string, joined: boolean) => void
  onRemoveFromGroup?: (p: Paper) => void
  emptyText: string
  emptyAction?: { label: string, onClick: () => void }
}) {
  const { tags, groups, settings } = useApp()
  /** 列表布局：card=卡片，其他（默认）走表格 */
  const isCard = settings.listLayout === 'card'
  const tagIndex = useMemo(() => buildTagIndex(tags), [tags])

  const rows = useMemo<RowItem[]>(() => {
    const arr: RowItem[] = []
    for (let i = 0; i < win.total; i++) {
      const p = win.paperAt(i)
      arr.push(p
        ? { type: 'paper', p, open: false }
        : { type: 'skeleton' })
    }
    return arr
  }, [win.total, win.paperAt])

  if (win.total === 0) {
    return (
      <div className="absolute inset-0 flex flex-col items-center justify-center gap-3">
        <span className="text-sm text-faint">
          {win.error
            ? `加载失败：${win.error}`
            : win.loading ? '正在加载…' : emptyText}
        </span>
        {emptyAction
          ? (
              <button
                type="button"
                className="cursor-pointer rounded-md border border-chipborder bg-panel px-3 py-1.5 text-sm text-accent hover:bg-hover"
                onClick={emptyAction.onClick}
              >
                {emptyAction.label}
              </button>
            )
          : null}
      </div>
    )
  }

  const data = {
    rows,
    selId,
    onPaperClick,
    groups: groups.map(g => ({ id: g.id, name: g.name })),
    onToggleGroup,
    onRemoveFromGroup,
    tagIndex,
  }

  if (isCard) {
    return (
      <PaperCardList
        total={win.total}
        paperAt={win.paperAt}
        ensureRange={win.ensureRange}
        selId={selId}
        onPaperClick={onPaperClick}
        groups={groups.map(g => ({ id: g.id, name: g.name }))}
        onToggleGroup={onToggleGroup}
        onRemoveFromGroup={onRemoveFromGroup}
      />
    )
  }
  return (
    <ListPane>
      {scrollElement => (
        <ListAny
          scrollElement={scrollElement}
          rowComponent={Row}
          rowCount={rows.length}
          rowHeight={ROW_HEIGHT}
          rowProps={data}
          defaultHeight={600}
          overscanCount={8}
          onRowsRendered={(visible: { startIndex: number, stopIndex: number }) =>
            win.ensureRange(visible.startIndex, visible.stopIndex)}
        />
      )}
    </ListPane>
  )
}
