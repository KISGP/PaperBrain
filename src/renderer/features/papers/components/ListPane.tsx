import type React from 'react'
import ScrollPane from '@renderer/components/ui/ScrollPane'
import ListHeader from '@renderer/features/papers/components/ListHeader'
import { gridTemplate, useListColumnsStore, visibleColumns } from '@renderer/features/papers/store/listColumns'
import { useSettledWidth } from '@renderer/lib/useSettledWidth'
import { createContext, useMemo, useState } from 'react'

/** 标签表头的内容宽度，已扣除与行相同的内边距和分隔线。 */
export const TagContentWidthContext = createContext(0)

// 列宽拖动只更新公共模板，保持虚拟列表的子树引用稳定。
function PaperGrid({ children }: { children: React.ReactNode }) {
  const order = useListColumnsStore(s => s.order)
  const hidden = useListColumnsStore(s => s.hidden)
  const widths = useListColumnsStore(s => s.widths)
  const resize = useListColumnsStore(s => s.resize)
  const template = gridTemplate(visibleColumns(order, hidden), widths, resize?.eff)
  return (
    <div
      className="flex h-full min-h-0 min-w-0 flex-col overflow-hidden"
      style={{ '--paper-columns': template } as React.CSSProperties}
    >
      {children}
    </div>
  )
}

function TagWidthProvider({ cell, children }: {
  cell: HTMLDivElement | null
  children: React.ReactNode
}) {
  // 只有标签数量依赖测量结果。隐藏再显示标签列时，重新观测新表头。
  const ref = useMemo(() => ({ current: cell }), [cell])
  const width = useSettledWidth(ref)
  return <TagContentWidthContext value={width}>{children}</TagContentWidthContext>
}

export default function ListPane({
  children,
}: {
  /** 渲染列表主体，入参是 Radix ScrollArea 的滚动元素。 */
  children: (scrollElement: HTMLDivElement | null) => React.ReactNode
}) {
  const [tagCell, setTagCell] = useState<HTMLDivElement | null>(null)
  const [viewport, setViewport] = useState<HTMLDivElement | null>(null)
  return (
    <PaperGrid>
      <ListHeader tagRef={setTagCell} />
      <TagWidthProvider cell={tagCell}>
        <ScrollPane viewportRef={setViewport} className="min-h-0 flex-1">
          {children(viewport)}
        </ScrollPane>
      </TagWidthProvider>
    </PaperGrid>
  )
}
