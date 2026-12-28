import { type CollisionDetection, DndContext, type DragMoveEvent, MeasuringStrategy, PointerSensor, pointerWithin, useDraggable, useDroppable, useSensor, useSensors } from '@dnd-kit/core'
import { Button } from '@renderer/components/ui/Button'
import ModalShell, { ModalPresence } from '@renderer/components/ui/ModalShell'
import { clearCommentDraft, commentDraftOf, setCommentDraft } from '@renderer/features/annotations/commentDraftStore'
import CardComment from '@renderer/features/annotations/components/CardComment'
import { type PageAnnotationOverlay } from '@renderer/features/annotations/hooks/useAnnotationOverlay'
import { ANNOTATION_CARD_GAP, type AnnotationCardSide } from '@renderer/features/annotations/lib/annotationLayout'
import { MarkdownInput } from '@renderer/features/markdown/components/MarkdownInput'
import { cn } from '@renderer/lib/cn'
import { OVERLAY_Z } from '@renderer/styles/overlayZ'
import { DEFAULT_ANN_COLOR } from '@shared/lib/annColors'
import { type Annotation, type AnnotationCardOrder } from '@shared/types'
import { type Editor } from '@tiptap/core'
import { GripVertical, Maximize2, RotateCcw, X } from 'lucide-react'
import { type KeyboardEvent, useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'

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
/* 头行图标钮的形状覆盖：头行仅 22px 高，取最小档并保留 4px 圆角，焦点环收细到 1px 以贴合行高 */
const CARD_BTN_CLASS = 'rounded-sm focus-visible:ring-1 focus-visible:ring-accent'

const gutterCollision: CollisionDetection = args =>
  pointerWithin(args).map(collision => ({
    ...collision,
    data: { ...collision.data, pointerY: args.pointerCoordinates?.y },
  }))

function GutterDropArea({ side, width, height }: { side: AnnotationCardSide, width: number, height: number }) {
  const { setNodeRef } = useDroppable({ id: side })
  return <div ref={setNodeRef} className="absolute top-0" style={{ [side]: 0, width, height }} />
}

function AnnotationCard({
  annotation,
  ov,
  paperId,
  enabled,
  focusAnnId,
  onReset,
  onKeyboardMove,
}: {
  annotation: Annotation
  ov: PageAnnotationOverlay
  paperId: string
  enabled: boolean
  focusAnnId?: string
  onReset?: () => void
  onKeyboardMove: (id: string, key: string) => void
}) {
  const id = annotation.id
  const [expanded, setExpanded] = useState(false)
  const modalEditorRef = useRef<Editor | null>(null)
  const savingRef = useRef(false)
  const { registerCard, cardLayout, activeId, setActiveId, cardDragging, cardW, saveComment, onDelete } = ov
  const { setNodeRef, setActivatorNodeRef, attributes, listeners, isDragging, transform } = useDraggable({ id, disabled: !enabled })
  const suspendHover = cardDragging || isDragging
  const setRef = useCallback((element: HTMLDivElement | null) => {
    setNodeRef(element)
    registerCard(id, element)
  }, [registerCard, id, setNodeRef])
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
  const commitEditor = async () => {
    if (savingRef.current)
      return
    savingRef.current = true
    try {
      modalEditorRef.current?.commands.blur()
      const draft = commentDraftOf(id)
      if (draft === undefined || !(await saveComment(id, draft)))
        return
      // 写入期间继续输入的内容仍是未提交草稿。
      if (commentDraftOf(id) !== draft)
        return
      clearCommentDraft(id)
      setExpanded(false)
    }
    finally {
      savingRef.current = false
    }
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
          <Button
            ref={setActivatorNodeRef}
            type="button"
            variant="ghost"
            size="icon-2xs"
            {...attributes}
            aria-describedby={undefined}
            aria-label="拖动批注卡片，或按方向键移动"
            title="拖动批注卡片"
            aria-disabled={!enabled}
            className={cn(CARD_BTN_CLASS, 'cursor-grab active:cursor-grabbing aria-disabled:cursor-default')}
            onKeyDown={onKeyDown}
          >
            <GripVertical aria-hidden="true" />
          </Button>
          <span className="flex-1" />
          <Button
            type="button"
            variant="ghost"
            size="icon-2xs"
            title="全屏编辑"
            aria-label="全屏编辑"
            className={cn(CARD_BTN_CLASS, suspendHover && 'invisible')}
            onClick={openEditor}
          >
            <Maximize2 aria-hidden="true" />
          </Button>
          {!suspendHover && onReset && (
            <Button
              type="button"
              variant="ghost"
              size="icon-2xs"
              title="恢复本页自动排布"
              aria-label="恢复本页自动排布"
              className={CARD_BTN_CLASS}
              onClick={onReset}
            >
              <RotateCcw aria-hidden="true" />
            </Button>
          )}
          <Button
            type="button"
            variant="ghost"
            size="icon-2xs"
            title="删除批注"
            aria-label="删除批注"
            className={cn(
              CARD_BTN_CLASS,
              'text-danger-text hover:bg-danger/15 hover:text-danger [&_svg]:size-2.5',
              suspendHover && 'invisible',
            )}
            onClick={() => onDelete(id)}
          >
            <X aria-hidden="true" strokeWidth={2.4} />
          </Button>
        </div>
        <CardComment a={annotation} paperId={paperId} onSave={(id, md) => { void saveComment(id, md) }} focusAnnId={focusAnnId} />
      </div>
      {/* 批注层容器 pointer-events-none 且页面包裹带 contain，弹窗须 portal 到 body 才可点、不被裁 */}
      <ModalPresence keepMounted>
        {expanded
          && createPortal(
            <ModalShell
              z={OVERLAY_Z.modal}
              ariaLabel="编辑批注"
              escClose
              dismissOnBackdrop
              onDismiss={() => { void commitEditor() }}
              panelClassName="flex h-[85vh] w-[60rem] flex-col overflow-hidden"
            >
              <div className="flex h-9 shrink-0 items-center justify-between border-b border-panel-border px-3 text-sm text-muted">
                <span>编辑批注</span>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-2xs"
                  title="关闭并保存"
                  aria-label="关闭并保存"
                  className={CARD_BTN_CLASS}
                  onClick={() => { void commitEditor() }}
                >
                  <X aria-hidden="true" />
                </Button>
              </div>
              <MarkdownInput
                value={commentDraftOf(id) ?? (annotation.comment || '')}
                paperId={paperId}
                imageEditing={false}
                placeholder="添加评论…"
                autoFocus
                escRevert={false}
                avoidInitialMathSourceEdit
                className="min-h-0 flex-1 overflow-y-auto"
                contentClassName="p-4 annotation-comment"
                onEditorReady={(editor) => { modalEditorRef.current = editor }}
                onChange={(md) => {
                  setCommentDraft(id, md)
                }}
              />
            </ModalShell>,
            document.body,
          )}
      </ModalPresence>
    </>
  )
}

function findDropSlot(event: DragMoveEvent, snapshot: DragSnapshot, pageTop: number): DropSlot | null {
  const collision = event.collisions?.[0]
  const side = collision?.id
  const pointerY: unknown = collision?.data?.pointerY
  if ((side !== 'left' && side !== 'right') || typeof pointerY !== 'number')
    return null
  const y = pointerY - pageTop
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
  paperId,
  width,
  pageHeight,
  focusAnnId,
  manual,
  enabled,
  onSave,
  onDragChange,
}: {
  ov: PageAnnotationOverlay
  paperId: string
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
  const { cardLayout, cardAnns, cardW } = ov
  const resetId = manual && (cardLayout.order.left[0] ?? cardLayout.order.right[0])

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
    const top = layerRef.current?.getBoundingClientRect().top
    return dragRef.current && top !== undefined
      ? findDropSlot(event, dragRef.current, top)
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
        className="pointer-events-none absolute inset-0"
        data-annotation-cards-pending={!ov.cardsReady}
      >
        {SIDES.map((side) => {
          const lastId = cardLayout.order[side].at(-1)
          const last = lastId
            ? cardLayout.positions.get(lastId)
            : undefined
          const height = Math.max(pageHeight, last
            ? last.top + last.height + ANNOTATION_CARD_GAP
            : 0)
          return <GutterDropArea key={side} side={side} width={width} height={height} />
        })}
        {cardAnns.map(annotation => (
          <AnnotationCard
            key={annotation.id}
            annotation={annotation}
            ov={ov}
            paperId={paperId}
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
    </DndContext>
  )
}
