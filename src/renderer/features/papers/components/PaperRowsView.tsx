/**
 * @description 论文行视图装配（分组/标签等子集视图共用）：窗口行构造、列表布局切换、空态与
 * react-window 装配一份实现——子集视图不再各持一份拷贝。
 */

import type React from 'react'
import { useApp } from '@renderer/app/hooks/useApp'
import { Button } from '@renderer/components/ui/Button'
import ListPane from '@renderer/features/papers/components/ListPane'
import PaperCardList from '@renderer/features/papers/components/PaperCardList'
import { Row } from '@renderer/features/papers/components/PaperListRow'
import { ROW_HEIGHT, type RowItem } from '@renderer/features/papers/components/PaperTableModel'
import { type PaperWindow } from '@renderer/features/papers/hooks/usePaperWindow'
import { listLayoutOf } from '@renderer/features/papers/lib/listLayout'
import { cn } from '@renderer/lib/cn'
import { PaperRowsView as skin } from '@renderer/themes/parts/papers'
import { buildTagIndex } from '@shared/lib/paperOrder'
import { type Paper } from '@shared/types'
import { useMemo } from 'react'
import { List } from 'react-window'

// react-window 的 List 在 v2 中 props 泛型较重，这里按运行时用法使用
const ListAny = List as unknown as React.ComponentType<Record<string, unknown>>

/**
 * @description 论文子集视图主体：布局切换 + 空态；行菜单动作由调用方注入。
 */
export default function PaperRowsView({
  win,
  selId,
  onPaperClick,
  onToggleGroup,
  onRemoveFromGroup,
  onRevealPaperFolder,
  emptyText,
  emptyAction,
}: {
  win: PaperWindow
  selId: string | null
  onPaperClick: (id: string) => void
  onToggleGroup: (paper: Paper, groupId: string, joined: boolean) => void
  onRemoveFromGroup?: (p: Paper) => void
  // 在资源管理器中打开论文附件根目录。
  onRevealPaperFolder: (id: string) => void
  emptyText: string
  emptyAction?: { label: string, onClick: () => void }
}) {
  const { tags, groups, settings } = useApp()
  const { total, paperAt } = win
  const layout = listLayoutOf(settings.listLayout)
  const grid = layout === 'grid'
    ? win
    : undefined
  const tagIndex = useMemo(() => buildTagIndex(tags), [tags])

  const rowAt = (index: number): RowItem => {
    const p = paperAt(index)
    return p
      ? { type: 'paper', p, open: false }
      : { type: 'skeleton' }
  }

  if (win.total === 0) {
    return (
      <div className={cn('absolute inset-0 flex flex-col items-center justify-center', skin.container)}>
        <span className={skin.hint}>
          {win.error
            ? `加载失败：${win.error}`
            : win.loading ? '正在加载…' : emptyText}
        </span>
        {emptyAction
          ? (
              <Button type="button" variant="default" size="sm" onClick={emptyAction.onClick}>
                {emptyAction.label}
              </Button>
            )
          : null}
      </div>
    )
  }

  const data = {
    rowAt,
    selId,
    onPaperClick,
    groups: groups.map(g => ({ id: g.id, name: g.name })),
    onToggleGroup,
    onRemoveFromGroup,
    onRevealPaperFolder,
    tagIndex,
  }

  if (layout !== 'table') {
    return (
      <PaperCardList
        grid={grid}
        gridCover3d={settings.gridCover3d === true}
        total={win.total}
        paperAt={win.paperAt}
        ensureRange={win.ensureRange}
        selId={selId}
        onPaperClick={onPaperClick}
        groups={groups}
        onToggleGroup={onToggleGroup}
        onRemoveFromGroup={onRemoveFromGroup}
        onRevealPaperFolder={onRevealPaperFolder}
      />
    )
  }
  return (
    <ListPane>
      {scrollElement => (
        <ListAny
          scrollElement={scrollElement}
          rowComponent={Row}
          rowCount={total}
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
