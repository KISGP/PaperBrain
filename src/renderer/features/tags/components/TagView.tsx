import { useApp } from '@renderer/app/hooks/useApp'
import PaperList from '@renderer/features/papers/components/PaperList'
import { cn } from '@renderer/lib/cn'
import { useUiStore } from '@renderer/store/store'
import { TagView as skin } from '@renderer/themes/parts/tags'
import { buildTagIndex, tagPathIn } from '@shared/lib/paperOrder'
import { useMemo } from 'react'

/**
 * @description 标签路径用于展示，查询范围由主进程按标签及其全部子标签解析。
 */
export default function TagView() {
  const activeTagId = useUiStore(state => state.activeTagId)
  const { tags } = useApp()
  const tagIndex = useMemo(() => buildTagIndex(tags), [tags])
  const tag = activeTagId
    ? tagIndex.get(activeTagId)
    : null
  if (!tag) {
    return (
      <div className={cn('absolute inset-0 flex items-center justify-center', skin.panel)}>
        <span className={skin.hint}>标签不存在或已被删除</span>
      </div>
    )
  }

  const path = tagPathIn(tagIndex, tag.id)
  return (
    <PaperList
      key={tag.id}
      filter={{ tagId: tag.id }}
      emptyText="此标签还没有论文"
      toolbarTitle={<span className={cn('min-w-0', skin.heading)} title={path}>{path}</span>}
    />
  )
}
