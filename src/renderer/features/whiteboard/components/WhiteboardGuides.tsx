import { type CardAlignment, type ResizeDimensionGuide } from '@renderer/features/whiteboard/types'
import { cn } from '@renderer/lib/cn'
import { WhiteboardGuides as skin } from '@renderer/themes/parts/whiteboard'
import { useViewportStore, ViewportPortal } from '@xyflow/react'

export function WhiteboardAlignmentGuides({ alignment }: { alignment: CardAlignment }) {
  const thickness = useViewportStore(state => 1 / state.transform[2])
  return (
    <ViewportPortal>
      {alignment.x && (
        <div
          className={cn('pointer-events-none absolute z-1001', alignment.x.anchor === 0.5
            ? skin.divBg
            : skin.divBgAccent)}
          data-axis="x"
          data-anchor={alignment.x.anchor === 0.5
            ? 'center'
            : 'edge'}
          style={{
            left: alignment.x.coordinate,
            top: alignment.x.from,
            width: thickness,
            height: alignment.x.to - alignment.x.from,
          }}
        />
      )}
      {alignment.y && (
        <div
          className={cn('pointer-events-none absolute z-1001', alignment.y.anchor === 0.5
            ? skin.divBg2
            : skin.divBgAccent)}
          data-axis="y"
          data-anchor={alignment.y.anchor === 0.5
            ? 'center'
            : 'edge'}
          style={{
            left: alignment.y.from,
            top: alignment.y.coordinate,
            width: alignment.y.to - alignment.y.from,
            height: thickness,
          }}
        />
      )}
    </ViewportPortal>
  )
}

export function WhiteboardResizeGuides({ guides }: { guides: ResizeDimensionGuide[] }) {
  const thickness = useViewportStore(state => 1 / state.transform[2])
  return (
    <ViewportPortal>
      {guides.map(guide => (
        <div
          key={guide.axis}
          className={cn('pointer-events-none absolute z-1001 [&>span]:absolute [&>span]:whitespace-nowrap', skin.divBgAccent2)}
          data-axis={guide.axis}
          style={guide.axis === 'x'
            ? {
                left: guide.from,
                top: guide.coordinate,
                width: guide.to - guide.from,
                height: thickness,
              }
            : {
                left: guide.coordinate,
                top: guide.from,
                width: thickness,
                height: guide.to - guide.from,
              }}
        >
          <span
            className={guide.axis === 'x'
              ? 'top-0 left-1/2 -translate-1/2'
              : 'top-1/2 left-0 -translate-x-full -translate-y-1/2'}
            style={{
              fontSize: `${11 * thickness}px`,
              padding: `${2 * thickness}px ${5 * thickness}px`,
            }}
          >
            {guide.axis === 'x'
              ? `宽 ${Math.round(guide.value)}`
              : `高 ${Math.round(guide.value)}`}
          </span>
        </div>
      ))}
    </ViewportPortal>
  )
}
