import { WhiteboardActionsContext } from '@renderer/features/whiteboard/context'
import { colorValue } from '@renderer/features/whiteboard/lib/colors'
import { CARD_SUMMARY_MAX_ZOOM } from '@renderer/features/whiteboard/lib/constants'
import { type WhiteboardNode } from '@renderer/features/whiteboard/types'
import { type NodeProps, NodeResizer, useViewportStore } from '@xyflow/react'
import { X } from 'lucide-react'
import { type CSSProperties, use } from 'react'

export function WhiteboardGroup({ id, data, selected }: NodeProps<WhiteboardNode>) {
  const actions = use(WhiteboardActionsContext)!
  const summary = useViewportStore(state => state.transform[2] <= CARD_SUMMARY_MAX_ZOOM)
  const showSummaryLabel = summary && actions.editingId !== id
  const tint = colorValue(data.color)
  const borderStyle = data.borderStyle ?? 'dashed'
  return (
    <div
      className="pb-whiteboard-group-node relative box-border size-full"
      style={{
        '--pb-whiteboard-group-delete-size': '1.75rem',
        '--pb-whiteboard-group-notch-gap': '0.5rem',
        '--pb-whiteboard-group-notch-radius': 'calc(var(--pb-whiteboard-group-delete-size) / 2 + var(--pb-whiteboard-group-notch-gap))',
        '--pb-whiteboard-group-notch-tangent': 'calc(var(--pb-whiteboard-group-notch-radius) * tan(15deg))',
        '--pb-whiteboard-group-notch-extent': 'calc(var(--pb-whiteboard-group-notch-radius) + var(--pb-whiteboard-group-notch-tangent))',
        '--pb-whiteboard-group-notch-transition-handle': 'calc(var(--pb-whiteboard-group-notch-radius) * 0.16)',
        '--pb-whiteboard-group-notch-arc-handle': 'calc(var(--pb-whiteboard-group-notch-radius) * 0.3572655899)',
        '--pb-whiteboard-group-corner-radius': '1rem',
        '--pb-whiteboard-group-corner-control-inset': 'calc(var(--pb-whiteboard-group-corner-radius) * 0.44771525)',
      } as CSSProperties}
    >
      <div
        className="pb-whiteboard-group relative box-border size-full rounded-2xl border border-[color-mix(in_srgb,var(--color-accent)_60%,var(--color-hairline))] bg-[color-mix(in_srgb,var(--color-accent)_4%,transparent)] transition-[border-shape] duration-220 ease-in-out data-[border-style=dashed]:border-dashed data-[border-style=none]:border-solid data-[border-style=solid]:border-solid app-motion-reduce:transition-none"
        data-selected={selected}
        data-border-style={borderStyle}
        data-summary={summary && actions.editingId !== id}
        style={{
          borderColor: borderStyle === 'none'
            ? selected
              ? 'var(--color-accent)'
              : 'transparent'
            : tint ?? (selected
              ? 'var(--color-hairline)'
              : undefined),
          backgroundColor: tint
            ? `color-mix(in srgb, ${tint} 9%, transparent)`
            : undefined,
        }}
      >
        <div className={`absolute top-[0.7rem] left-[0.85rem] max-w-[calc(100%-1.7rem)] truncate text-xs font-semibold text-muted ${showSummaryLabel ? 'text-2xl' : ''}`} title="拖动分组以移动其中的卡片">
          {actions.editingId === id
            ? (
                <input
                  autoFocus
                  aria-label="分组名称"
                  className="nodrag nopan w-48 max-w-full bg-transparent text-xs font-semibold text-muted outline-none"
                  value={data.label}
                  onChange={event => actions.changeLabel(id, event.currentTarget.value)}
                  onBlur={() => actions.endEdit(id)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' || event.key === 'Escape') {
                      event.preventDefault()
                      event.currentTarget.blur()
                    }
                  }}
                />
              )
            : (
                <span onDoubleClick={(event) => {
                  event.stopPropagation()
                  actions.beginEdit(id)
                }}
                >
                  {data.label || '双击命名分组'}
                </span>
              )}
        </div>
      </div>
      <NodeResizer
        isVisible={selected}
        minWidth={240}
        minHeight={160}
        color="var(--color-accent)"
        handleClassName="pb-whiteboard-resize-handle"
        lineClassName="pb-whiteboard-resize-line"
        onResizeStart={(event, params) => actions.resizeStart(id, event, params)}
        onResize={(event, params) => actions.resize(id, event, params)}
        onResizeEnd={() => actions.resizeEnd(id)}
      />
      <button
        type="button"
        className="nodrag nopan pointer-events-none invisible absolute top-0 right-0 z-8 grid size-(--pb-whiteboard-group-delete-size) translate-x-1/2 -translate-y-1/2 scale-[0.86] cursor-pointer place-items-center rounded-full border-2 border-panel bg-[color-mix(in_srgb,var(--color-danger-text)_12%,var(--color-panel))] p-0 text-danger-text opacity-0 shadow-pb-float transition-[opacity,scale,visibility] delay-220 duration-220 ease-in-out hover:bg-danger-text hover:text-panel focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line data-[visible=true]:pointer-events-auto data-[visible=true]:visible data-[visible=true]:scale-100 data-[visible=true]:opacity-100 data-[visible=true]:delay-0 app-motion-reduce:transition-none"
        data-visible={selected}
        aria-label="删除分组"
        aria-hidden={!selected}
        title="删除分组"
        disabled={!selected}
        tabIndex={selected
          ? 0
          : -1}
        onPointerDown={event => event.stopPropagation()}
        onDoubleClick={event => event.stopPropagation()}
        onClick={(event) => {
          event.stopPropagation()
          actions.deleteGroup(id)
        }}
      >
        <X size={14} aria-hidden="true" />
      </button>
    </div>
  )
}
