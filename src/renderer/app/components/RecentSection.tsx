/**
 * @description 侧栏最近访问区块：按最近阅读时间展示论文，点击打开默认附件。
 */

import * as ContextMenu from '@radix-ui/react-context-menu'
import RailEmptyCard from '@renderer/app/components/RailEmptyCard'
import { useApp } from '@renderer/app/hooks/useApp'
import { Button } from '@renderer/components/ui/Button'
import { openDefaultAttachment } from '@renderer/features/papers/lib/openDefaultAttachment'
import { cn } from '@renderer/lib/cn'
import { useUiStore } from '@renderer/store/store'
import { MENU_PANEL_CLS, menuItemCls } from '@renderer/styles/menu'
import { type Paper } from '@shared/types'
import { useQuery } from '@tanstack/react-query'
import { ChevronDown, ChevronRight, FileText, History } from 'lucide-react'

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
  const { setSideOpen, toggleRecentCollapsed } = useApp()
  const recentQuery = useQuery({
    queryKey: ['recentPapers', limit],
    queryFn: () => window.api.papersRecent(limit),
    enabled: sideOpen && !recentCollapsed,
  })
  const canShowRows = sideOpen && !recentCollapsed
  const papers = recentQuery.data ?? []
  const hideMenu = (
    <ContextMenu.Portal>
      <ContextMenu.Content className={MENU_PANEL_CLS}>
        <ContextMenu.Item className={menuItemCls(false)} onSelect={onHide}>
          隐藏
        </ContextMenu.Item>
      </ContextMenu.Content>
    </ContextMenu.Portal>
  )

  return (
    <section
      className={cn(
        'relative flex flex-col gap-0.5 px-2',
        canShowRows ? 'max-h-max min-h-0 flex-1' : 'flex-none',
      )}
      aria-label="最近访问"
    >
      <ContextMenu.Root>
        <ContextMenu.Trigger asChild>
          {!sideOpen
            ? (
                <Button
                  variant="ghost"
                  type="button"
                  className="mx-auto flex h-8.5 w-8 flex-none cursor-pointer items-center justify-center rounded-md border-0 bg-transparent text-muted transition-colors hover:bg-hover hover:text-text"
                  aria-label="最近访问"
                  title="最近访问"
                  onClick={() => {
                    setSideOpen(true)
                    if (recentCollapsed)
                      toggleRecentCollapsed()
                  }}
                >
                  <History size={17} className="shrink-0" />
                </Button>
              )
            : (
                <div className="flex h-6.5 flex-none items-center">
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    className="size-5 flex-none [&_svg]:size-3"
                    aria-label={recentCollapsed ? '展开最近访问' : '收起最近访问'}
                    aria-expanded={!recentCollapsed}
                    title={recentCollapsed ? '展开最近访问' : '收起最近访问'}
                    onClick={toggleRecentCollapsed}
                  >
                    {recentCollapsed
                      ? <ChevronRight size={13} />
                      : <ChevronDown size={13} />}
                  </Button>
                  <span className="truncate pl-0.5 text-xs font-medium tracking-wide text-faint uppercase">
                    最近访问
                  </span>
                </div>
              )}
        </ContextMenu.Trigger>
        {hideMenu}
      </ContextMenu.Root>

      {sideOpen && !recentCollapsed
        ? (
            <div className="min-h-0 flex-1 overflow-y-auto" aria-label="最近访问论文">
              {recentQuery.isPending
                ? (
                    <div className="flex h-10 items-center px-2 text-sm text-faint" role="status">
                      正在加载…
                    </div>
                  )
                : recentQuery.isError && !recentQuery.data
                  ? (
                      <div className="flex min-h-10 items-center justify-between gap-2 px-2 text-sm text-muted" role="alert">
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
                    : (
                        <ul className="space-y-0.5" aria-label="最近访问论文列表">
                          {papers.map(paper => <RecentPaperRow key={paper.id} paper={paper} />)}
                        </ul>
                      )}
            </div>
          )
        : null}
    </section>
  )
}

/**
 * @description 最近访问论文行，点击打开该论文的默认附件。
 * @param paper 最近访问的论文。
 */
function RecentPaperRow({ paper }: { paper: Paper }) {
  return (
    <li>
      <Button
        type="button"
        variant="ghost"
        className="flex h-auto min-h-8.5 w-full items-center justify-start gap-2 overflow-hidden rounded-md px-2 py-1 text-left text-sm text-muted hover:text-text"
        title={paper.title?.trim() || '未命名论文'}
        onClick={() => void openDefaultAttachment(paper.id)}
      >
        <FileText size={16} className="shrink-0" aria-hidden="true" />
        <span className="block min-w-0 truncate leading-5">{paper.title?.trim() || '未命名论文'}</span>
      </Button>
    </li>
  )
}
