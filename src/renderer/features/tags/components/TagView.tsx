/**
 * @description 标签视图：只读展示某标签（含全部子孙标签）下的论文，复用列表行组件；不提供加成员/移出。
 */

import { useApp } from '@renderer/app/hooks/useApp'
import PaperRowsView from '@renderer/features/papers/components/PaperRowsView'
import ResetSortButton from '@renderer/features/papers/components/ResetSortButton'
import { TitleTranslationMenu } from '@renderer/features/papers/components/TitleTranslationMenu'
import { usePaperWindow } from '@renderer/features/papers/hooks/usePaperWindow'
import { useListColumnsStore } from '@renderer/features/papers/store/listColumns'
import { useGroupToggle } from '@renderer/hooks/useGroupToggle'
import { cn } from '@renderer/lib/cn'
import { useUiStore } from '@renderer/store/store'
import { TagView as skin } from '@renderer/themes/parts/tags'
import { buildTagIndex, tagPathIn } from '@shared/lib/paperOrder'
import { effectiveTagColor } from '@shared/lib/tagColor'
import { useCallback, useMemo } from 'react'
import toast from 'react-hot-toast'

export default function TagView() {
  const sortKey = useListColumnsStore(state => state.sortKey)
  const sortDir = useListColumnsStore(state => state.sortDir)
  const selId = useUiStore(state => state.selId)
  const activeTagId = useUiStore(state => state.activeTagId)
  const { tags, setSelId } = useApp()
  const toggleGroup = useGroupToggle()
  const tag = tags.find(t => t.id === activeTagId) ?? null
  const tagIndex = useMemo(() => buildTagIndex(tags), [tags])

  /** 成员窗口：筛选为当前标签（主进程展开整棵子树） */
  const win = usePaperWindow({
    sort: sortKey,
    dir: sortDir,
    filter: activeTagId
      ? { tagId: activeTagId }
      : null,
  })

  const onPaperClick = useCallback((id: string) => setSelId(id), [setSelId])
  const revealPaperFolder = useCallback((paperId: string) => {
    if (!window.api || typeof window.api.revealAttachment !== 'function')
      return
    window.api
      .revealAttachment(paperId, '', 'directory')
      .then((res) => {
        if (res && 'error' in res && res.error)
          toast.error(res.error)
      })
      .catch((error: unknown) => toast.error(String((error as Error)?.message || error)))
  }, [])

  if (!tag) {
    return (
      <div className={cn('absolute inset-0 flex items-center justify-center', skin.panel)}>
        <span className={skin.hint}>标签不存在或已被删除</span>
      </div>
    )
  }

  return (
    <div className={cn('absolute inset-0 flex flex-col overflow-hidden', skin.panel)}>
      {/* 顶栏：完整路径 + 聚合篇数（只读，无管理动作）。不带拖拽区：app-region 按树序并集结算，工具行的 drag 会盖回浮动窗控的 no-drag；条带拖拽由顶栏行兜底 */}
      <div
        className={cn('workspace-bar relative z-40 flex h-11 flex-none items-center', skin.workspaceBar)}
      >
        <span
          className={cn('flex-none', skin.label)}
          style={{
            background: effectiveTagColor(tag, tagIndex),
          }}
          aria-hidden="true"
        />
        <span
          className={cn('min-w-0', skin.heading)}
          title={tagPathIn(tagIndex, tag.id)}
        >
          {tagPathIn(tagIndex, tag.id)}
        </span>
        <span className={cn('flex-none', skin.hint2)}>
          {win.total}
        </span>
        <TitleTranslationMenu key={tag.id} filter={{ tagId: tag.id }} />
        <ResetSortButton />
      </div>

      <div className="relative min-h-0 flex-1">
        <PaperRowsView
          win={win}
          selId={selId}
          onPaperClick={onPaperClick}
          onToggleGroup={toggleGroup}
          onRevealPaperFolder={revealPaperFolder}
          emptyText="此标签还没有论文"
        />
      </div>
    </div>
  )
}
