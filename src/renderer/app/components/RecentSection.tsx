/**
 * @description 侧栏最近访问区块：按最近阅读时间展示论文，点击打开默认附件。
 */

import * as ContextMenu from '@radix-ui/react-context-menu'
import RailEmptyCard from '@renderer/app/components/RailEmptyCard'
import { RailMenuItem } from '@renderer/app/components/RailMenuTrigger'
import RailSectionHeader from '@renderer/app/components/RailSectionHeader'
import { useApp } from '@renderer/app/hooks/useApp'
import { useRailRowHeight } from '@renderer/app/hooks/useRailRowHeight'
import { Button } from '@renderer/components/ui/Button'
import { openDefaultAttachment } from '@renderer/features/papers/lib/openDefaultAttachment'
import { cn } from '@renderer/lib/cn'
import { useUiStore } from '@renderer/store/store'
import { Rail as rail, RecentSection as skin } from '@renderer/themes/parts/app'
import { MENU_PANEL_CLS, menuItemCls } from '@renderer/themes/shared/menu'
import Surface from '@renderer/themes/Surface'
import { type Paper } from '@shared/types'
import { useQuery } from '@tanstack/react-query'
import { FileText, History } from 'lucide-react'
import { useState } from 'react'
import { List, type RowComponentProps } from 'react-window'

function useRecentPapers(limit: number, enabled: boolean) {
  return useQuery({
    queryKey: ['recentPapers', limit],
    queryFn: () => window.api.papersRecent(limit),
    enabled,
  })
}

function RecentMenu({ limit }: { limit: number }) {
  const query = useRecentPapers(limit, true)
  if (query.isPending)
    return <RailMenuItem label="正在加载…" />
  if (query.isError && !query.data) {
    return (
      <RailMenuItem
        label="加载失败，点击重试"
        onSelect={(event) => {
          event.preventDefault()
          void query.refetch()
        }}
      />
    )
  }
  if (!query.data?.length)
    return <RailMenuItem label="暂无最近访问" />
  return query.data.map(paper => (
    <RailMenuItem
      key={paper.id}
      label={paper.title?.trim() || '未命名论文'}
      icon={<FileText size={14} />}
      onSelect={() => void openDefaultAttachment(paper.id)}
    />
  ))
}

/**
 * @description 最近访问侧栏区块。
 */
export default function RecentSection({
  sideOpen,
  limit,
  onHide,
}: {
  sideOpen: boolean
  limit: number
  onHide: () => void
}) {
  const recentCollapsed = useUiStore(state => state.recentCollapsed)
  const { toggleRecentCollapsed } = useApp()
  const recentQuery = useRecentPapers(limit, sideOpen && !recentCollapsed)
  const canShowRows = sideOpen && !recentCollapsed
  const [scrollElement, setScrollElement] = useState<HTMLDivElement | null>(null)
  const rowHeight = useRailRowHeight()
  const papers = recentQuery.data ?? []
  const hideMenu = (
    <ContextMenu.Portal>
      <ContextMenu.Content className={MENU_PANEL_CLS}>
        <Surface variant="menu" />
        <ContextMenu.Item className={menuItemCls(false)} onSelect={onHide}>
          隐藏
        </ContextMenu.Item>
      </ContextMenu.Content>
    </ContextMenu.Portal>
  )

  return (
    <section
      className={cn(
        'relative flex flex-col',
        rail.section,
        canShowRows ? 'max-h-max min-h-0 flex-1' : 'flex-none',
      )}
      aria-label="最近访问"
    >
      <ContextMenu.Root>
        <RailSectionHeader
          sideOpen={sideOpen}
          icon={History}
          label="最近访问"
          collapsed={recentCollapsed}
          onToggle={toggleRecentCollapsed}
          renderMenu={() => <RecentMenu limit={limit} />}
        />
        {hideMenu}
      </ContextMenu.Root>

      {sideOpen && !recentCollapsed
        ? (
            <div ref={setScrollElement} className="no-scrollbar min-h-0 flex-1 overflow-y-auto" aria-label="最近访问论文">
              {recentQuery.isPending
                ? (
                    <div className={cn('flex h-10 items-center', skin.hint)} role="status">
                      正在加载…
                    </div>
                  )
                : recentQuery.isError && !recentQuery.data
                  ? (
                      <div className={cn('flex min-h-10 items-center justify-between', skin.secondary)} role="alert">
                        <span>加载失败</span>
                        <Button
                          type="button"
                          variant="ghost"
                          size="xs"
                          onClick={() => void recentQuery.refetch()}
                        >
                          重试
                        </Button>
                      </div>
                    )
                  : papers.length === 0
                    ? <RailEmptyCard icon={History} label="暂无最近访问" />
                    : scrollElement && (
                      <List
                        aria-label="最近访问论文列表"
                        scrollElement={scrollElement}
                        rowComponent={RecentPaperRow}
                        rowCount={papers.length}
                        rowHeight={rowHeight}
                        rowProps={{ papers }}
                        rowKey={(index, data) => data.papers[index].id}
                        defaultHeight={600}
                        overscanCount={8}
                      />
                    )}
            </div>
          )
        : null}
    </section>
  )
}

/**
 * @description 最近访问论文行，点击打开该论文的默认附件。
 */
function RecentPaperRow({ ariaAttributes, index, style, papers }: RowComponentProps<{ papers: Paper[] }>) {
  const paper = papers[index]
  return (
    <div {...ariaAttributes} style={style} className="absolute overflow-hidden">
      <Button
        type="button"
        variant="ghost"
        className={cn('flex size-full items-center justify-start overflow-hidden text-left', skin.paperButton)}
        title={paper.title?.trim() || '未命名论文'}
        onClick={() => void openDefaultAttachment(paper.id)}
      >
        <FileText size={16} className="shrink-0" aria-hidden="true" />
        <span className={cn('block min-w-0', skin.paperTitle)}>{paper.title?.trim() || '未命名论文'}</span>
      </Button>
    </div>
  )
}
