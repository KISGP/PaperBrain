/**
 * @description 批注页内控件层：提供笔迹改色与移动栏、文本流选中把手和选区操作浮条。
 */

import { Button } from '@renderer/components/ui/Button'
import { type PageAnnotationOverlay } from '@renderer/features/annotations/hooks/useAnnotationOverlay'
import { addWordbookEntry } from '@renderer/features/wordbook/lib/addEntry'
import { cn } from '@renderer/lib/cn'
import { logger } from '@renderer/lib/logger'
import { DEFAULT_PEN_WIDTH } from '@renderer/lib/penStroke'
import { DEFAULT_ANN_COLOR } from '@shared/lib/annColors'
import { type AnnotationSegment } from '@shared/types'
import {
  BookmarkPlus,
  Copy,
  Grip,
  Highlighter,
  Languages,
  MessagesSquare,
  Trash2,
  Underline,
  X,
} from 'lucide-react'
import { type PointerEvent as ReactPointerEvent, type RefObject, useRef, useState } from 'react'

interface InkBounds {
  minX: number
  minY: number
  maxX: number
  maxY: number
}

interface InkMoveDrag {
  id: string
  page: number
  pointerId: number
  startX: number
  startY: number
  pageWidth: number
  pageHeight: number
  segments: AnnotationSegment[]
  currentSegments: AnnotationSegment[]
  bounds: InkBounds
  moved: boolean
}

function inkBounds(segments: AnnotationSegment[], page: number): InkBounds | null {
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const segment of segments) {
    if (segment.page !== page)
      continue
    for (const stroke of segment.points ?? []) {
      for (const point of stroke) {
        if (!Number.isFinite(point[0]) || !Number.isFinite(point[1]))
          continue
        minX = Math.min(minX, point[0])
        minY = Math.min(minY, point[1])
        maxX = Math.max(maxX, point[0])
        maxY = Math.max(maxY, point[1])
      }
    }
  }
  return Number.isFinite(minX)
    ? { minX, minY, maxX, maxY }
    : null
}

function inkFrameBounds(
  segments: AnnotationSegment[],
  page: number,
  size: { w: number, h: number },
): { left: number, top: number, width: number, height: number } | null {
  const sw = size.w || 600
  const sh = size.h || 800
  const bounds = inkBounds(segments, page)
  if (!bounds)
    return null
  const strokeHalf = segments
    .filter(segment => segment.page === page && segment.points?.length)
    .reduce((max, segment) => {
      const thinning = typeof segment.pen?.thinning === 'number' && Number.isFinite(segment.pen.thinning)
        ? Math.max(0, Math.min(1, segment.pen.thinning))
        : 0
      const width = (segment.width ?? DEFAULT_PEN_WIDTH) * sw
      return Math.max(max, width * (0.5 + thinning * 0.5))
    }, 0)
  const padding = strokeHalf + 6
  const left = Math.max(0, bounds.minX * sw - padding)
  const top = Math.max(0, bounds.minY * sh - padding)
  const right = Math.min(sw, bounds.maxX * sw + padding)
  const bottom = Math.min(sh, bounds.maxY * sh + padding)
  return {
    left,
    top,
    width: right - left,
    height: bottom - top,
  }
}

function moveInkSegments(segments: AnnotationSegment[], page: number, dx: number, dy: number): AnnotationSegment[] {
  return segments.map((segment) => {
    if (segment.page !== page || !segment.points)
      return segment
    return {
      ...segment,
      points: segment.points.map(stroke => stroke.map((point) => {
        if (!Number.isFinite(point[0]) || !Number.isFinite(point[1]))
          return point
        return [
          point[0] + dx,
          point[1] + dy,
          ...point.slice(2),
        ]
      })),
    }
  })
}

/**
 * @description size：页面当前渲染尺寸（把手与浮条定位、浮条 clamp 用）。
 */
export default function PageOverlayControls({
  ov,
  size,
  pageNumber,
  wrapRef,
  onAddSelectionToChat,
  onTranslateSelection,
}: {
  ov: PageAnnotationOverlay
  size: { w: number, h: number }
  wrapRef: RefObject<HTMLDivElement | null>
  /** 所在页码（1 起；选区引用块的页码标注用）。 */
  pageNumber: number
  /** 选区「添加到聊天」：把选中文本以 markdown 引用块插入输入卡（宿主缺省则不显示该钮）。 */
  onAddSelectionToChat?: (text: string, page: number) => void
  onTranslateSelection: (
    text: string,
    anchor: { x: number, top: number, bottom: number },
  ) => void
}) {
  const {
    showAnns,
    cardDragging,
    pinnedId,
    activeId,
    setActiveId,
    annotations,
    quadsFor,
    dragQuads,
    startHandleDrag,
    selBar,
    barKind,
    lastColor,
    palette: PALETTE,
    createAt,
    copySelection,
    onBarKindChange,
    onUpdate,
    onDelete,
    inkMovePreview,
    setInkMovePreview,
  } = ov
  const [inkPaletteState, setInkPaletteState] = useState<{ id: string, open: boolean }>({ id: '', open: false })
  const inkMoveRef = useRef<InkMoveDrag | null>(null)
  const selectedInk = showAnns && activeId
    ? annotations.find(annotation => annotation.id === activeId && annotation.kind === 'ink')
    : undefined
  const selectedInkSegments = selectedInk?.segments ?? []
  const selectedInkRenderSegments = selectedInk && inkMovePreview?.id === selectedInk.id
    ? inkMovePreview.segments
    : selectedInkSegments
  const selectedInkBounds = selectedInk
    ? inkBounds(selectedInkRenderSegments, pageNumber)
    : null
  const selectedInkFrame = selectedInk
    ? inkFrameBounds(selectedInkRenderSegments, pageNumber, size)
    : null
  const inkColorsOpen = !!selectedInk
    && inkPaletteState.id === selectedInk.id
    && inkPaletteState.open
  const inkColor = selectedInk?.color || DEFAULT_ANN_COLOR
  const inkPalette = ov.palette.some(option => option.c.toLowerCase() === inkColor.toLowerCase())
    ? ov.palette
    : [
        { c: inkColor },
        ...ov.palette,
      ]

  const beginInkMove = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (!selectedInk || !selectedInkBounds || event.button !== 0)
      return
    const page = wrapRef.current?.getBoundingClientRect()
    if (!page || page.width <= 0 || page.height <= 0)
      return
    event.preventDefault()
    event.stopPropagation()
    inkMoveRef.current = {
      id: selectedInk.id,
      page: pageNumber,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      pageWidth: page.width,
      pageHeight: page.height,
      segments: selectedInkSegments,
      currentSegments: selectedInkSegments,
      bounds: selectedInkBounds,
      moved: false,
    }
    event.currentTarget.setPointerCapture(event.pointerId)
  }

  const moveInk = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const drag = inkMoveRef.current
    if (!drag || drag.pointerId !== event.pointerId)
      return
    const dx = Math.max(
      -drag.bounds.minX,
      Math.min(1 - drag.bounds.maxX, (event.clientX - drag.startX) / drag.pageWidth),
    )
    const dy = Math.max(
      -drag.bounds.minY,
      Math.min(1 - drag.bounds.maxY, (event.clientY - drag.startY) / drag.pageHeight),
    )
    drag.currentSegments = moveInkSegments(drag.segments, drag.page, dx, dy)
    drag.moved = Math.abs(dx) > 0 || Math.abs(dy) > 0
    setInkMovePreview({ id: drag.id, segments: drag.currentSegments })
  }

  const endInkMove = (event: ReactPointerEvent<HTMLButtonElement>) => {
    moveInk(event)
    const drag = inkMoveRef.current
    if (!drag || drag.pointerId !== event.pointerId)
      return
    if (selectedInk?.id !== drag.id) {
      inkMoveRef.current = null
      setInkMovePreview(null)
      return
    }
    inkMoveRef.current = null
    if (!drag.moved) {
      setInkMovePreview(null)
      return
    }
    void Promise.resolve(onUpdate(drag.id, { segments: drag.currentSegments }))
      .catch((error) => {
        logger().warn(
          '移动画笔标注失败:',
          error instanceof Error
            ? error.message
            : String(error),
        )
      })
      .finally(() => setInkMovePreview(null))
  }

  const cancelInkMove = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const drag = inkMoveRef.current
    if (!drag || drag.pointerId !== event.pointerId)
      return
    inkMoveRef.current = null
    setInkMovePreview(null)
  }

  const inkToolbar = selectedInk && selectedInkFrame
    ? (() => {
        const sw = size.w || 600
        const sh = size.h || 800
        const width = 148 + (inkColorsOpen
          ? inkPalette.length * 24 + 8
          : 0)
        const left = Math.max(0, Math.min(selectedInkFrame.left, sw - width))
        const above = selectedInkFrame.top >= 36
        const top = Math.max(0, Math.min(
          above
            ? selectedInkFrame.top - 32
            : selectedInkFrame.top + selectedInkFrame.height + 8,
          sh - 30,
        ))
        return (
          <div
            data-pen-ignore="true"
            className="absolute z-30 flex h-7 items-center gap-1 rounded-md border border-panel-border bg-panel px-1 shadow-pb-float"
            style={{ left, top, maxWidth: sw }}
            onMouseDown={event => event.stopPropagation()}
            onMouseUp={event => event.stopPropagation()}
            onClick={event => event.stopPropagation()}
          >
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              className="cursor-grab rounded-full text-faint active:cursor-grabbing"
              aria-label="拖动移动笔迹"
              title="拖动移动"
              onPointerDown={beginInkMove}
              onPointerMove={moveInk}
              onPointerUp={endInkMove}
              onPointerCancel={cancelInkMove}
            >
              <Grip />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              className="rounded-full"
              aria-label="选择笔迹颜色"
              aria-expanded={inkColorsOpen}
              title="选择笔迹颜色"
              onClick={() => setInkPaletteState({ id: selectedInk.id, open: !inkColorsOpen })}
            >
              <span className="size-3.5 rounded-full ring-1 ring-black/10" style={{ backgroundColor: inkColor }} />
            </Button>
            {inkColorsOpen && (
              <div className="flex items-center gap-0.5 border-l border-panel-border pl-1">
                {inkPalette.map(option => (
                  <Button
                    key={option.c}
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    className={cn('rounded-full', option.c.toLowerCase() === inkColor.toLowerCase() && 'bg-selected')}
                    aria-label={option.desc || option.c}
                    aria-pressed={option.c.toLowerCase() === inkColor.toLowerCase()}
                    title={option.desc || option.c}
                    onClick={() => {
                      setInkPaletteState({ id: selectedInk.id, open: false })
                      void onUpdate(selectedInk.id, { color: option.c })
                    }}
                  >
                    <span
                      className={cn(
                        'size-3.5 rounded-full ring-1 ring-black/10',
                        option.c.toLowerCase() === inkColor.toLowerCase() && 'ring-2 ring-accent-line ring-offset-1 ring-offset-panel',
                      )}
                      style={{ backgroundColor: option.c }}
                    />
                  </Button>
                ))}
              </div>
            )}
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              className="rounded-full text-danger-text hover:bg-danger/15 hover:text-danger"
              aria-label="删除笔迹"
              title="删除笔迹"
              onClick={() => {
                setInkPaletteState({ id: selectedInk.id, open: false })
                onDelete(selectedInk.id)
                setActiveId(null)
              }}
            >
              <Trash2 />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              className="rounded-full"
              aria-label="关闭工具栏"
              title="关闭工具栏"
              onClick={() => {
                setInkPaletteState({ id: selectedInk.id, open: false })
                setActiveId(null)
              }}
            >
              <X />
            </Button>
          </div>
        )
      })()
    : null
  const inkFrame = selectedInkFrame
    ? (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute z-20 border border-dashed border-accent-line"
          style={{
            left: selectedInkFrame.left,
            top: selectedInkFrame.top,
            width: selectedInkFrame.width,
            height: selectedInkFrame.height,
          }}
        />
      )
    : null

  const runTranslate = () => {
    if (!selBar)
      return
    const bounds = wrapRef.current?.getBoundingClientRect()
    if (!bounds)
      return
    const toolbarTop = selBar.py >= 44
      ? selBar.py - 44
      : selBar.by + 8
    onTranslateSelection(selBar.text, {
      x: bounds.left + selBar.px,
      top: bounds.top + toolbarTop,
      bottom: bounds.top + toolbarTop + 42,
    })
  }

  return (
    <>
      {inkFrame}
      {inkToolbar}
      {/* 选中批注的前后把手（首行左缘 = 起点，末行右缘 = 终点）。HTML div 实现（命中测试可靠）：
            可见部分 = 3px 实心蓝条，命中区 = 16px 透明列；拖动 = 文本流语义重选（useEdgeDrag，首尾行可停半行），
            拖动中把手 pointer-events 关闭以保证 caretRangeFromPoint 命中文本层；钉住态（点击高亮）或卡片悬停时出现。 */}
      {showAnns
        && !cardDragging
        && (pinnedId || activeId)
        && (() => {
          const handleId = pinnedId || activeId
          const a = annotations.find(x => x.id === handleId)
          // ink 批注是自由笔迹，无文本流语义，不参与边缘把手重选
          if (!a || a.kind === 'ink' || a.kind === 'text')
            return null
          const qs
            = dragQuads && dragQuads.id === a.id
              ? dragQuads.quads
              : quadsFor(a)
          const first = qs[0]
          const last = qs[qs.length - 1]
          if (!first || !last)
            return null
          const sw = size.w || 600
          const sh = size.h || 800
          const dragging = dragQuads?.id === a.id
          const handleStyle = (
            left: number,
            top: number,
            height: number,
          ): React.CSSProperties => ({
            position: 'absolute',
            left: left * sw - 8,
            top: top * sh,
            width: 16,
            height,
            cursor: 'col-resize',
            zIndex: 30,
            pointerEvents: dragging ? 'none' : undefined,
          })
          return (
            <>
              {/* 前把手 */}
              <div
                style={handleStyle(first.x, first.y, first.h * sh)}
                onPointerDown={startHandleDrag(a, 'front')}
                onClick={e => e.stopPropagation()}
              >
                <div className="ml-[6.5px] h-full w-0.75 rounded bg-accent opacity-50" />
              </div>
              {/* 后把手 */}
              <div
                style={handleStyle(last.x + last.w, last.y, last.h * sh)}
                onPointerDown={startHandleDrag(a, 'back')}
                onClick={e => e.stopPropagation()}
              >
                <div className="ml-[6.5px] h-full w-0.75 rounded bg-accent opacity-50" />
              </div>
            </>
          )
        })()}

      {selBar && (
        <div
          className="absolute z-30 w-max rounded-full border border-panel-border bg-panel p-1 shadow-pb-float"
          style={{
            left: Math.max(0, Math.min(selBar.px - 107, (size.w || 600) - 215)),
            top: selBar.py >= 44
              ? selBar.py - 44
              : selBar.by + 8,
          }}
          onMouseDown={e => e.preventDefault()}
          onMouseUp={e => e.stopPropagation()}
          onClick={e => e.stopPropagation()}
        >
          <div className="flex items-center gap-1">
            <Button
              variant="ghost"
              type="button"
              size="icon"
              className={cn(
                'rounded-full',
                barKind === 'highlight' && 'bg-blue-soft font-medium text-accent',
              )}
              title="高亮"
              aria-label="高亮"
              aria-pressed={barKind === 'highlight'}
              onClick={() => onBarKindChange('highlight')}
            >
              <Highlighter />
            </Button>
            <Button
              variant="ghost"
              type="button"
              size="icon"
              className={cn(
                'rounded-full',
                barKind === 'underline' && 'bg-blue-soft font-medium text-accent',
              )}
              title="下划线"
              aria-label="下划线"
              aria-pressed={barKind === 'underline'}
              onClick={() => onBarKindChange('underline')}
            >
              <Underline />
            </Button>
            <div className="mx-1 h-4 w-px flex-none bg-hairline" />
            {PALETTE.map(c => (
              <Button
                key={c.c}
                type="button"
                variant="ghost"
                size="icon"
                className={cn(
                  'size-5 rounded-full transition-transform duration-100 hover:scale-110 active:scale-95',
                  lastColor.toLowerCase() === c.c.toLowerCase()
                    ? 'ring-[1.5px] ring-text'
                    : 'ring-1 ring-black/10',
                )}
                style={{ background: c.c }}
                title={c.desc
                  ? `${c.c} · ${c.desc}`
                  : c.c}
                aria-label={`${c.desc || c.c}${barKind === 'underline'
                  ? '下划线'
                  : '高亮'}`}
                onClick={() =>
                  void createAt(selBar.quads, selBar.text, c.c, barKind)}
              />
            ))}
            <div className="mx-1 h-4 w-px flex-none bg-hairline" />
            {onAddSelectionToChat && (
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="rounded-full"
                title="添加到聊天"
                aria-label="添加到聊天"
                onClick={() => onAddSelectionToChat(selBar.text, pageNumber)}
              >
                <MessagesSquare />
              </Button>
            )}
            <div className="mx-1 h-4 w-px flex-none bg-hairline" />
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="rounded-full"
              title="复制选中文本"
              aria-label="复制选中文本"
              onClick={copySelection}
            >
              <Copy />
            </Button>
            <div className="mx-1 h-4 w-px flex-none bg-hairline" />
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="rounded-full"
              title="翻译选中文本"
              aria-label="翻译选中文本"
              onClick={() => void runTranslate()}
            >
              <Languages />
            </Button>
            <div className="mx-1 h-4 w-px flex-none bg-hairline" />
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="rounded-full"
              title="收藏到词句收藏"
              aria-label="收藏到词句收藏"
              onClick={() => void addWordbookEntry(selBar.text, '')}
            >
              <BookmarkPlus />
            </Button>
          </div>
        </div>
      )}

    </>
  )
}
