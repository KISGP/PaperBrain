/**
 * @description 列表面板：测量可用轨道宽度（容器宽减左右内边距）并经上下文下发给表头与行，
 * 使列宽压缩自适应在同一空间基准上进行，表头与行模板恒一致、横向永不溢出。
 * 滚动由 Radix ScrollArea 的 Viewport 提供：原生滚动 + 覆盖式滚动条，滚动条不占布局宽度，
 * 表头（滚动区外）与行（滚动区内）可用宽度恒等；Viewport 同时作为虚拟列表的滚动容器下发。
 * 测量走 settle 纪律（useSettledWidth）：检查器挤压动画/窗口拖拽期间 trackSpace 不变，
 * 停稳后一次提交——表头与全部行不再逐帧重渲染。
 */

import type React from 'react'
import ScrollPane from '@renderer/components/ui/ScrollPane'
import ListHeader from '@renderer/features/papers/components/ListHeader'
import { useSettledWidth } from '@renderer/lib/useSettledWidth'
import { createContext, use, useRef, useState } from 'react'

/**
 * @description 容器左右内边距之和（pl-pane-label + pr-3），轨道空间 = 容器宽 − 该值。
 */
const PANE_PAD_X = 30 + 12

const TrackSpaceContext = createContext<number | null>(null)

/**
 * @description 当前面板的可用轨道空间 px（null=未完成首帧测量，不压缩）。
 * @returns 轨道空间 px 或 null。
 */
export function useTrackSpace(): number | null {
  return use(TrackSpaceContext)
}

export default function ListPane({
  children,
}: {
  /** 渲染列表主体，入参是 Radix ScrollArea 的滚动元素。 */
  children: (scrollElement: HTMLDivElement | null) => React.ReactNode
}) {
  const rootRef = useRef<HTMLDivElement | null>(null)
  const width = useSettledWidth(rootRef)
  const [viewport, setViewport] = useState<HTMLDivElement | null>(null)

  const trackSpace = width > 0
    ? width - PANE_PAD_X
    : null

  return (
    <TrackSpaceContext value={trackSpace}>
      <div className="flex h-full min-h-0 flex-col">
        <ListHeader />
        {/* Viewport 的 overflow-x 恒为 hidden：settle 期间 trackSpace 保持旧值，行内容按旧列宽
            排布会临时超出行槽，裁切兜底防横向滚动条闪现；行菜单 portal 到 body 不受影响 */}
        <ScrollPane
          rootRef={rootRef}
          viewportRef={setViewport}
          className="min-h-0 flex-1"
        >
          {children(viewport)}
        </ScrollPane>
      </div>
    </TrackSpaceContext>
  )
}
