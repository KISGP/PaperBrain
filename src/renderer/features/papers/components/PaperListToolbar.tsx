import { Badge } from '@renderer/components/ui/Badge'
import { Button } from '@renderer/components/ui/Button'
import ButtonGroup from '@renderer/components/ui/ButtonGroup'
import ListLayoutSwitch from '@renderer/features/papers/components/ListLayoutToggle'
import ResetSortButton from '@renderer/features/papers/components/ResetSortButton'
import { TitleTranslationMenu } from '@renderer/features/papers/components/TitleTranslationMenu'
import { type PaperSelection } from '@renderer/features/papers/hooks/usePaperSelection'
import { cn } from '@renderer/lib/cn'
import { PaperList as skin } from '@renderer/themes/parts/papers'
import Surface from '@renderer/themes/Surface'
import { type PaperFilter } from '@shared/types'
import { CheckSquare } from 'lucide-react'
import { type ReactNode } from 'react'

export default function PaperListToolbar({ toolbarTitle, toolbarEnd, filter, total, selection }: {
  toolbarTitle?: ReactNode
  toolbarEnd?: ReactNode
  filter: PaperFilter | null
  total: number
  selection: PaperSelection
}) {
  const { selectMode, selectAll, toggleSelectMode, toggleSelectAll } = selection

  // 窗口拖拽由顶栏承接，避免工具栏拖拽区域盖住浮动窗控。
  return (
    <div
      className={cn(
        'relative z-40 flex h-11 flex-none items-center',
        skin.container,
        'paper-toolbar',
        toolbarTitle ? skin.container4 : skin.container5,
      )}
    >
      {toolbarTitle && (
        <div className="paper-list-title flex min-w-0 flex-1 items-center">
          {toolbarTitle}
          <Badge variant="secondary" className={skin.count}>{total}</Badge>
        </div>
      )}
      <ButtonGroup size="sm" aria-label="论文列表操作" className="library-actions min-w-0">
        <Surface variant="toolbar" />
        <ListLayoutSwitch />
        <Button
          variant="ghost"
          type="button"
          size="icon-sm"
          aria-pressed={selectMode}
          aria-label="多选"
          title="多选"
          onClick={toggleSelectMode}
          className={cn('[-webkit-app-region:no-drag]', selectMode && skin.action)}
        >
          <CheckSquare />
        </Button>
        <TitleTranslationMenu filter={filter} />
        <ResetSortButton />
        {selectMode
          ? (
              <Button
                variant="ghost"
                type="button"
                size="sm"
                aria-pressed={selectAll}
                className={cn(
                  '[-webkit-app-region:no-drag]',
                  skin.action2,
                  selectAll && skin.action,
                )}
                onClick={toggleSelectAll}
              >
                <CheckSquare />
                {selectAll ? '取消全选' : '全选'}
              </Button>
            )
          : null}
      </ButtonGroup>
      <div className={cn('flex flex-none items-center', skin.container6)}>
        {!toolbarTitle
          ? (
              <span className={skin.hint}>
                共
                {' '}
                {total}
                {' '}
                篇
              </span>
            )
          : null}
        {toolbarEnd}
      </div>
    </div>
  )
}
