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
import { useUiStore } from '@renderer/store/store'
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
      <div className="absolute inset-0 flex items-center justify-center bg-panel">
        <span className="text-sm text-faint">标签不存在或已被删除</span>
      </div>
    )
  }

  return (
    <div className="absolute inset-0 flex flex-col overflow-hidden bg-panel">
      {/* 顶栏：完整路径 + 聚合篇数（只读，无管理动作）。不带拖拽区：app-region 按树序并集结算，工具行的 drag 会盖回浮动窗控的 no-drag；条带拖拽由顶栏行兜底 */}
      <div
        className="relative z-40 flex h-11 flex-none items-center gap-2 border-b border-chipborder bg-panel pr-titlebar-reserve pl-pane-label"
      >
        <span
          className="size-2 flex-none rounded-full"
          style={{
            background: effectiveTagColor(tag, tagIndex),
          }}
          aria-hidden="true"
        />
        <span
          className="min-w-0 truncate text-md font-semibold text-text"
          title={tagPathIn(tagIndex, tag.id)}
        >
          {tagPathIn(tagIndex, tag.id)}
        </span>
        <span className="flex-none text-sm text-faint tabular-nums">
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
