import type { CollisionDetection, DragMoveEvent } from '@dnd-kit/core'
import type { Annotation, AnnotationCardOrder } from '@shared/types'
import type { KeyboardEvent } from 'react'
import type { PageAnnotationOverlay } from '../hooks/useAnnotationOverlay'
import type { AnnotationCardSide } from '../lib/annotationLayout'
import {

  DndContext,

  MeasuringStrategy,
  PointerSensor,
  pointerWithin,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
} from '@dnd-kit/core'
import { DEFAULT_ANN_COLOR } from '@shared/lib/annColors'
import { GripVertical, Maximize2, RotateCcw, X } from 'lucide-react'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import MarkdownInput from '@/components/ui/MarkdownInput'
import ModalShell from '@/components/ui/ModalShell'
import { cn } from '@/lib/cn'
import { OVERLAY_Z } from '@/styles/overlayZ'
import { clearCommentDraft, commentDraftOf, setCommentDraft } from '../commentDraftStore'
import { ANNOTATION_CARD_GAP } from '../lib/annotationLayout'
import CardComment from './CardComment'

/**
 * @description 落点为移除被拖卡片后的目标栏与插入下标。
 */
interface DropSlot { side: AnnotationCardSide, index: number, lineTop: number }

/**
 * @description 同一次拖动使用开始时的卡片顺序和保存依据。
 */
interface DragSnapshot {
  id: string
  layout: PageAnnotationOverlay['cardLayout']
  expected: AnnotationCardOrder | null
}

const SIDES = ['left', 'right'] as const
const CARD_ROW_CLASS = 'flex h-5.5 shrink-0 select-none items-center gap-1 border-b border-panel-border bg-panel-soft px-1.5 text-muted'
const ROW_BTN_CLASS = 'flex size-4 items-center justify-center rounded-sm hover:bg-hover hover:text-text focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent'

const gutterCollision: CollisionDetection = args =>
  pointerWithin(args).map(collision => ({
    ...collision,
    data: { ...collision.data, pointerY: args.pointerCoordinates?.y },
  }))

function GutterDropArea({ side, width, scrollable }: { side: AnnotationCardSide, width: number, scrollable: boolean }) {
  const { setNodeRef } = useDroppable({ id: side })
  return <div ref={setNodeRef} className={cn('absolute inset-y-0', scrollable && 'pointer-events-auto')} style={{ [side]: 0, width }} />
}

function AnnotationCard({
  annotation,
  ov,
  enabled,
  focusAnnId,
  onReset,
  onKeyboardMove,
}: {
  annotation: Annotation
  ov: PageAnnotationOverlay
  enabled: boolean
  focusAnnId?: string
  onReset?: () => void
  onKeyboardMove: (id: string, key: string) => void
}) {
  const id = annotation.id
  const [expanded, setExpanded] = useState(false)
  const { cardRefs, cardLayout, activeId, setActiveId, cardDragging, cardW, saveComment, onDelete } = ov
  const { setNodeRef, setActivatorNodeRef, attributes, listeners, isDragging, transform } = useDraggable({ id, disabled: !enabled })
  const suspendHover = cardDragging || isDragging
  const setRef = useCallback((element: HTMLDivElement | null) => {
    setNodeRef(element)
    if (element)
      cardRefs.current.set(id, element)
    else cardRefs.current.delete(id)
  }, [cardRefs, id, setNodeRef])
  const position = cardLayout.positions.get(id)
  // 全屏编辑：草稿存域级 store 而非本卡 ref——宿主卡被页面虚拟化卸载(窗口 resize 换页)后重开不丢稿。
  // hook 须在 early return 之前调用（position 缺失分支跳过 hook 会破坏调用顺序一致性）。
  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (!event.key.startsWith('Arrow'))
      return
    event.preventDefault()
    event.stopPropagation()
    onKeyboardMove(id, event.key)
  }
  const openEditor = () => {
    // 已有未提交草稿时保留(重开恢复),否则以批注现值为起点
    if (commentDraftOf(id) === undefined)
      setCommentDraft(id, annotation.comment || '')
    setExpanded(true)
  }
  const commitEditor = () => {
    saveComment(id, commentDraftOf(id) ?? (annotation.comment || ''))
    clearCommentDraft(id)
    setExpanded(false)
  }
  if (!position)
    return null

  return (
    <>
      <div
        ref={setRef}
        className={cn(
          'absolute z-10 rounded-none border border-panel-border bg-panel text-sm shadow-pb',
          suspendHover ? 'pointer-events-none' : 'pointer-events-auto',
          !suspendHover && activeId === id && 'ring-1 ring-accent',
          isDragging && 'z-30 opacity-85',
        )}
        style={{
          [position.side]: 0,
          top: position.top,
          width: cardW,
          borderLeft: `3px solid ${annotation.color || DEFAULT_ANN_COLOR}`,
          transform: transform
            ? `translate3d(${transform.x}px, ${transform.y}px, 0)`
            : undefined,
        }}
        onMouseEnter={suspendHover
          ? undefined
          : () => setActiveId(id)}
        onMouseLeave={suspendHover
          ? undefined
          : () => setActiveId(current => current === id
              ? null
              : current)}
        onContextMenu={(event) => {
          if ((event.target as HTMLElement).closest('.ProseMirror'))
            return
          event.preventDefault()
          event.stopPropagation()
        }}
      >
        <div
          {...listeners}
          className={cn(CARD_ROW_CLASS, enabled ? 'cursor-grab touch-none active:cursor-grabbing' : 'cursor-default')}
        >
          <button
            ref={setActivatorNodeRef}
            type="button"
            {...attributes}
            aria-describedby={undefined}
            aria-label="拖动批注卡片，或按方向键移动"
            title="拖动批注卡片"
            aria-disabled={!enabled}
            className={cn(ROW_BTN_CLASS, 'cursor-grab active:cursor-grabbing aria-disabled:cursor-default')}
            onKeyDown={onKeyDown}
          >
            <GripVertical aria-hidden="true" className="size-3" />
          </button>
          <span className="flex-1" />
          <button
            type="button"
            title="全屏编辑"
            aria-label="全屏编辑"
            className={cn(ROW_BTN_CLASS, suspendHover && 'invisible')}
            onClick={openEditor}
          >
            <Maximize2 aria-hidden="true" className="size-3" />
          </button>
          {!suspendHover && onReset && (
            <button
              type="button"
              title="恢复本页自动排布"
              aria-label="恢复本页自动排布"
              className={ROW_BTN_CLASS}
              onClick={onReset}
            >
              <RotateCcw aria-hidden="true" className="size-3" />
            </button>
          )}
          <button
            type="button"
            title="删除批注"
            aria-label="删除批注"
            className={cn(ROW_BTN_CLASS, 'text-danger-text hover:bg-danger/15 hover:text-danger', suspendHover && 'invisible')}
            onClick={() => onDelete(id)}
          >
            <X aria-hidden="true" className="size-2.5" strokeWidth={2.4} />
          </button>
        </div>
        <CardComment a={annotation} onSave={saveComment} focusAnnId={focusAnnId} />
      </div>
      {/* 批注层容器 pointer-events-none 且页面包裹带 contain，弹窗须 portal 到 body 才可点、不被裁 */}
      {expanded
        && createPortal(
          <ModalShell
            z={OVERLAY_Z.modal}
            ariaLabel="编辑批注"
            escClose
            dismissOnBackdrop
            onDismiss={commitEditor}
            panelClassName="flex h-[85vh] w-[60rem] flex-col overflow-hidden"
          >
            <div className="flex h-9 shrink-0 items-center justify-between border-b border-panel-border px-3 text-sm text-muted">
              <span>编辑批注</span>
              <button
                type="button"
                title="关闭并保存"
                aria-label="关闭并保存"
                className={ROW_BTN_CLASS}
                onClick={commitEditor}
              >
                <X aria-hidden="true" className="size-3" />
              </button>
            </div>
            <MarkdownInput
              value={commentDraftOf(id) ?? (annotation.comment || '')}
              placeholder="添加评论…"
              autoFocus
              escRevert={false}
              avoidInitialMathSourceEdit
              className="min-h-0 flex-1 overflow-y-auto"
              contentClassName="p-4 annotation-comment"
              onChange={(md) => {
                setCommentDraft(id, md)
              }}
            />
          </ModalShell>,
          document.body,
        )}
    </>
  )
}

function findDropSlot(event: DragMoveEvent, snapshot: DragSnapshot, layer: HTMLDivElement): DropSlot | null {
  const collision = event.collisions?.[0]
  const side = collision?.id
  const pointerY: unknown = collision?.data?.pointerY
  if ((side !== 'left' && side !== 'right') || typeof pointerY !== 'number')
    return null
  const { top, bottom } = layer.getBoundingClientRect()
  if (pointerY < top || pointerY >= bottom)
    return null
  const y = pointerY - top + layer.scrollTop
  const cards = snapshot.layout.order[side].filter(id => id !== snapshot.id)
  const positions = snapshot.layout.positions
  for (const [index, id] of cards.entries()) {
    const { top, height } = positions.get(id)!
    if (y < top + height / 2) {
      return {
        side,
        index,
        lineTop: Math.max(0, top - ANNOTATION_CARD_GAP / 2),
      }
    }
  }
  const last = positions.get(cards[cards.length - 1])
  return {
    side,
    index: cards.length,
    lineTop: last
      ? last.top + last.height + ANNOTATION_CARD_GAP / 2
      : y,
  }
}

export default function AnnotationGutter({
  ov,
  width,
  pageHeight,
  focusAnnId,
  manual,
  enabled,
  onSave,
  onDragChange,
}: {
  ov: PageAnnotationOverlay
  width: number
  pageHeight: number
  focusAnnId?: string
  manual: AnnotationCardOrder | null
  enabled: boolean
  onSave: (expected: AnnotationCardOrder | null, order: AnnotationCardOrder | null) => void
  onDragChange: (dragging: boolean) => void
}) {
  const layerRef = useRef<HTMLDivElement>(null)
  const dragRef = useRef<DragSnapshot | null>(null)
  const [drop, setDrop] = useState<DropSlot | null>(null)
  const sensors = useSensors(useSensor(PointerSensor, {
    activationConstraint: { distance: 5 },
  }))
  const { cardLayout, cardAnns, cardW, setCardScrollTop } = ov
  const resetId = manual && (cardLayout.order.left[0] ?? cardLayout.order.right[0])
  const contentHeight = SIDES.reduce((height, side) => {
    const lastId = cardLayout.order[side].at(-1)
    const last = lastId && cardLayout.positions.get(lastId)
    return last
      ? Math.max(height, last.top + last.height + ANNOTATION_CARD_GAP)
      : height
  }, pageHeight)

  useLayoutEffect(() => {
    const layer = layerRef.current
    if (!layer)
      return
    setCardScrollTop(layer.scrollTop)
    const onWheel = (event: WheelEvent) => {
      if (event.ctrlKey || event.metaKey || event.deltaX !== 0)
        return
      const { scrollTop, scrollHeight, clientHeight } = layer
      if ((event.deltaY < 0 && scrollTop > 0)
        || (event.deltaY > 0 && scrollTop + clientHeight < scrollHeight - 1)) {
        event.stopPropagation()
      }
    }
    layer.addEventListener('wheel', onWheel, { passive: true })
    return () => layer.removeEventListener('wheel', onWheel)
  }, [setCardScrollTop])
  useEffect(() => () => {
    if (!dragRef.current)
      return
    dragRef.current = null
    onDragChange(false)
  }, [onDragChange])

  const commitMove = (snapshot: DragSnapshot, side: AnnotationCardSide, index: number) => {
    const { id, expected, layout } = snapshot
    const oldSide = layout.positions.get(id)?.side
    if (!enabled || !oldSide || (oldSide === side && layout.order[side][index] === id))
      return
    const order = {
      left: layout.order.left.filter(key => key !== id),
      right: layout.order.right.filter(key => key !== id),
    }
    order[side].splice(index, 0, id)
    onSave(expected, order)
  }

  const onKeyboardMove = (id: string, key: string) => {
    const position = cardLayout.positions.get(id)
    if (!position)
      return
    const { side } = position
    const index = cardLayout.order[side].indexOf(id)
    const snapshot = { id, layout: cardLayout, expected: manual }
    if (key === 'ArrowUp' && index > 0)
      commitMove(snapshot, side, index - 1)
    if (key === 'ArrowDown' && index < cardLayout.order[side].length - 1)
      commitMove(snapshot, side, index + 1)
    if (key === 'ArrowLeft' && side === 'right')
      commitMove(snapshot, 'left', Math.min(index, cardLayout.order.left.length))
    if (key === 'ArrowRight' && side === 'left')
      commitMove(snapshot, 'right', Math.min(index, cardLayout.order.right.length))
  }

  const dropSlot = (event: DragMoveEvent) => {
    const layer = layerRef.current
    return dragRef.current && layer
      ? findDropSlot(event, dragRef.current, layer)
      : null
  }
  const cancelDrag = () => {
    if (!dragRef.current)
      return
    dragRef.current = null
    setDrop(null)
    onDragChange(false)
  }
  const previewDrop = (event: DragMoveEvent) => {
    const next = dropSlot(event)
    setDrop(prev => prev?.side === next?.side && prev?.index === next?.index && prev?.lineTop === next?.lineTop
      ? prev
      : next)
  }

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={gutterCollision}
      measuring={{
        droppable: { strategy: MeasuringStrategy.Always },
      }}
      onDragStart={({ active }) => {
        if (typeof active.id !== 'string')
          return
        dragRef.current = { id: active.id, layout: cardLayout, expected: manual }
        onDragChange(true)
      }}
      onDragOver={previewDrop}
      onDragMove={previewDrop}
      onDragEnd={(event) => {
        const snapshot = dragRef.current
        const slot = dropSlot(event)
        cancelDrag()
        if (snapshot && slot)
          commitMove(snapshot, slot.side, slot.index)
      }}
      onDragCancel={cancelDrag}
    >
      <div
        ref={layerRef}
        className="no-scrollbar pointer-events-none absolute inset-0 overflow-x-hidden overflow-y-auto"
        onScroll={event => setCardScrollTop(event.currentTarget.scrollTop)}
      >
        <div className="relative" style={{ height: contentHeight }}>
          {SIDES.map(side => (
            <GutterDropArea key={side} side={side} width={width} scrollable={contentHeight > pageHeight} />
          ))}
          {cardAnns.map(annotation => (
            <AnnotationCard
              key={annotation.id}
              annotation={annotation}
              ov={ov}
              enabled={enabled}
              focusAnnId={focusAnnId}
              onReset={enabled && resetId === annotation.id
                ? () => onSave(manual, null)
                : undefined}
              onKeyboardMove={onKeyboardMove}
            />
          ))}
          {drop && (
            <div className="absolute z-25 h-0.5 bg-accent" style={{ [drop.side]: 0, top: drop.lineTop, width: cardW }} />
          )}
        </div>
      </div>
    </DndContext>
  )
}
