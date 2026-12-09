/**
 * @description PDF 页内文字标注层：提供文本框编辑、移动、缩放与颜色选择。
 */

import { Button } from '@renderer/components/ui/Button'
import Select, { type SelectOption } from '@renderer/components/ui/Select'
import { Textarea } from '@renderer/components/ui/Textarea'
import { cn } from '@renderer/lib/cn'
import { type AnnColor, DEFAULT_ANN_COLOR } from '@shared/lib/annColors'
import { type Annotation, type AnnotationSegment } from '@shared/types'
import { Grip, MoveDiagonal2, X } from 'lucide-react'
import { type MouseEvent, type PointerEvent, type RefObject, useEffect, useLayoutEffect, useRef, useState } from 'react'

const PT_TO_CSS_PX = 4 / 3
const DEFAULT_FONT_SIZE = 12
const FONT_SIZES = [10, 12, 14, 16, 18, 24, 32]
const DRAFT_ID = 'pending-text-annotation'

interface BoxRect { x: number, y: number, w: number, h: number }

interface TextAnnotationDrag {
  kind: 'move' | 'resize'
  pointerId: number
  startX: number
  startY: number
  rect: BoxRect
  currentRect: BoxRect
  fontSize: number
  currentFontSize: number
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value))
}

function segmentRect(value: unknown): BoxRect | null {
  if (!value || typeof value !== 'object')
    return null
  const segment = value as AnnotationSegment
  const rect = Array.isArray(segment.quads)
    ? segment.quads[0]
    : null
  if (!rect || typeof rect !== 'object' || ![rect.x, rect.y, rect.w, rect.h].every(Number.isFinite) || rect.w <= 0 || rect.h <= 0)
    return null
  const x = clamp(rect.x, 0, 0.998)
  const y = clamp(rect.y, 0, 0.998)
  return {
    x,
    y,
    w: clamp(rect.w, 0.002, 1 - x),
    h: clamp(rect.h, 0.002, 1 - y),
  }
}

function segmentText(segment: AnnotationSegment): string {
  return typeof segment.text === 'string'
    ? segment.text
    : ''
}

function safeAnnotationColor(color: string | undefined): string {
  return color && /^#[0-9a-f]{6}$/i.test(color)
    ? color
    : DEFAULT_ANN_COLOR
}

function annotationTextColor(color: string): string {
  return `#${[1, 3, 5]
    .map(offset => Math.round(Number.parseInt(color.slice(offset, offset + 2), 16) * 0.52).toString(16).padStart(2, '0'))
    .join('')}`
}

function TextAnnotationBox({
  annotation,
  segment: incomingSegment,
  colors,
  size,
  scale,
  wrapRef,
  editing,
  isNew,
  onEdit,
  onSave,
  onDraftChange,
  onColorChange,
  onCancel,
  onDelete,
}: {
  annotation: Annotation
  segment: AnnotationSegment
  colors: AnnColor[]
  size: { w: number, h: number }
  scale: number
  wrapRef: RefObject<HTMLDivElement | null>
  editing: boolean
  isNew: boolean
  onEdit: (id: string) => void
  onSave: (id: string, segment: AnnotationSegment) => Promise<boolean>
  onDraftChange: (id: string, segment: AnnotationSegment) => void
  onColorChange: (id: string, color: string) => Promise<boolean>
  onCancel: (id: string, isNew: boolean) => void
  onDelete: (id: string) => void
}) {
  const boxRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const dragRef = useRef<TextAnnotationDrag | null>(null)
  const savingRef = useRef(false)
  const [movingRect, setMovingRect] = useState<BoxRect | null>(null)
  const [fontSizeOverride, setFontSizeOverride] = useState<number | null>(null)
  const [colorOverride, setColorOverride] = useState<string | null>(null)
  const [colorOptionsOpen, setColorOptionsOpen] = useState(false)
  const segment = incomingSegment
  const segmentFontSize = typeof segment.fontSize === 'number' && Number.isFinite(segment.fontSize)
    ? clamp(segment.fontSize, 6, 72)
    : DEFAULT_FONT_SIZE
  const fontSize = fontSizeOverride ?? segmentFontSize
  const text = segmentText(segment)
  const color = safeAnnotationColor(colorOverride ?? annotation.color)
  const textColor = annotationTextColor(color)
  const rect = movingRect ?? segmentRect(segment)
  const pageSize = { w: size.w || 600, h: size.h || 800 }
  const palette = colors.some(option => option.c === color)
    ? colors
    : [
        { c: color },
        ...colors,
      ]
  const fontOptions: SelectOption[] = FONT_SIZES.map(size => ({
    value: String(size),
    label: `${size} pt`,
  }))
  if (!FONT_SIZES.includes(fontSize)) {
    fontOptions.unshift({
      value: String(fontSize),
      label: `${fontSize.toFixed(1)} pt`,
    })
  }

  useEffect(() => {
    if (editing)
      inputRef.current?.focus()
  }, [annotation.id, editing])

  useLayoutEffect(() => {
    if (!editing || !inputRef.current)
      return
    const input = inputRef.current
    input.style.height = 'auto'
    input.style.height = `${input.scrollHeight}px`
  }, [
    editing,
    fontSize,
    rect?.w,
    scale,
    text,
  ])

  const segmentFromElement = (text: string, nextFontSize = fontSize): AnnotationSegment => {
    const box = boxRef.current?.getBoundingClientRect()
    const page = wrapRef.current?.getBoundingClientRect()
    if (!box || !page || page.width <= 0 || page.height <= 0) {
      return {
        ...segment,
        text,
        fontSize: nextFontSize,
      }
    }
    const x = clamp((box.left - page.left) / page.width, 0, 0.998)
    const y = clamp((box.top - page.top) / page.height, 0, 0.998)
    return {
      ...segment,
      text,
      fontSize: nextFontSize,
      quads: [
        {
          x,
          y,
          w: clamp(box.width / page.width, 0.002, 1 - x),
          h: clamp(box.height / page.height, 0.002, 1 - y),
        },
      ],
    }
  }

  const commit = async () => {
    if (savingRef.current)
      return
    savingRef.current = true
    try {
      const text = inputRef.current?.value ?? segmentText(segment)
      if (!text.trim()) {
        if (!isNew)
          onDelete(annotation.id)
        setMovingRect(null)
        setFontSizeOverride(null)
        setColorOptionsOpen(false)
        onCancel(annotation.id, isNew)
        return
      }
      const saved = await onSave(annotation.id, segmentFromElement(text))
      if (!saved) {
        inputRef.current?.focus()
        return
      }
      setMovingRect(null)
      if (!isNew) {
        setColorOptionsOpen(false)
        onCancel(annotation.id, false)
      }
    }
    finally {
      savingRef.current = false
    }
  }

  const beginGesture = (kind: TextAnnotationDrag['kind'], event: PointerEvent<HTMLButtonElement>) => {
    if (event.button !== 0 || !editing)
      return
    event.preventDefault()
    event.stopPropagation()
    const measured = segmentRect(segmentFromElement(inputRef.current?.value ?? segmentText(segment)))
    const current = measured ?? movingRect ?? rect
    if (!current)
      return
    dragRef.current = {
      kind,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      rect: current,
      currentRect: current,
      fontSize,
      currentFontSize: fontSize,
    }
    event.currentTarget.setPointerCapture(event.pointerId)
  }

  const moveGesture = (event: PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current
    if (!drag || drag.pointerId !== event.pointerId)
      return
    const dx = event.clientX - drag.startX
    const dy = event.clientY - drag.startY
    if (drag.kind === 'move') {
      drag.currentRect = {
        ...drag.rect,
        x: clamp(drag.rect.x + dx / pageSize.w, 0, 1 - drag.rect.w),
        y: clamp(drag.rect.y + dy / pageSize.h, 0, 1 - drag.rect.h),
      }
    }
    else {
      const maxWidth = 1 - drag.rect.x
      const minWidth = Math.min((fontSize * PT_TO_CSS_PX * scale + 18) / pageSize.w, maxWidth)
      drag.currentRect = {
        ...drag.rect,
        w: clamp(drag.rect.w + dx / pageSize.w, minWidth, maxWidth),
      }
      drag.currentFontSize = clamp(Math.round(drag.fontSize * Math.exp(dy / 240) * 10) / 10, 6, 72)
      setFontSizeOverride(drag.currentFontSize)
    }
    setMovingRect(drag.currentRect)
  }

  const endGesture = (event: PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current
    if (!drag || drag.pointerId !== event.pointerId)
      return
    setMovingRect(drag.currentRect)
    if (drag.kind === 'resize')
      setFontSizeOverride(drag.currentFontSize)
    dragRef.current = null
  }

  const changeFontSize = (value: string) => {
    const nextFontSize = clamp(Number(value), 6, 72)
    setFontSizeOverride(nextFontSize)
    if (isNew)
      onDraftChange(annotation.id, segmentFromElement(inputRef.current?.value ?? segmentText(segment), nextFontSize))
  }

  const changeColor = async (nextColor: string) => {
    if (nextColor === color)
      return
    if (!isNew)
      setColorOverride(nextColor)
    const saved = await onColorChange(annotation.id, nextColor)
    if (!saved || !isNew)
      setColorOverride(null)
  }

  if (!rect)
    return null

  const availableWidth = Math.max(1, (1 - rect.x) * pageSize.w)
  const minWidth = Math.min(fontSize * PT_TO_CSS_PX * scale + 18, availableWidth)
  const renderedWidth = Math.max(minWidth, rect.w * pageSize.w)
  const toolbarBelow = rect.y * pageSize.h < 36
  const toolbarWidth = 140 + (colorOptionsOpen
    ? palette.length * 24 + 8
    : 0)
  const toolbarLeft = Math.max(
    -rect.x * pageSize.w,
    Math.min(0, pageSize.w - rect.x * pageSize.w - toolbarWidth),
  )

  return (
    <div
      ref={boxRef}
      className={cn(
        'absolute z-1 rounded border bg-transparent',
        editing
          ? 'shadow-sm'
          : 'shadow-none',
      )}
      role={editing ? undefined : 'button'}
      tabIndex={editing ? undefined : 0}
      aria-label={`第 ${segment.page} 页文字标注`}
      style={{
        left: rect.x * pageSize.w,
        top: rect.y * pageSize.h,
        width: Math.min(renderedWidth, availableWidth),
        maxWidth: availableWidth,
        minWidth,
        boxSizing: 'border-box',
        borderColor: editing ? color : 'transparent',
        color: textColor,
        fontSize: `${fontSize * PT_TO_CSS_PX * scale}px`,
        lineHeight: 1.45,
        pointerEvents: 'auto',
      }}
      onClick={(event) => {
        event.stopPropagation()
        if (!editing)
          onEdit(annotation.id)
      }}
      onKeyDown={(event) => {
        if (!editing && (event.key === 'Enter' || event.key === ' ')) {
          event.preventDefault()
          onEdit(annotation.id)
        }
      }}
      onPointerDown={event => event.stopPropagation()}
      onMouseDown={event => event.stopPropagation()}
      onMouseMove={event => event.stopPropagation()}
      onMouseUp={event => event.stopPropagation()}
      onBlurCapture={(event) => {
        if (!editing)
          return
        const next = event.relatedTarget
        if (next instanceof Node && boxRef.current?.contains(next))
          return
        if (next instanceof Element && next.closest('.annotation-font-menu'))
          return
        queueMicrotask(() => {
          const active = document.activeElement
          if (active instanceof Node && boxRef.current?.contains(active))
            return
          if (active instanceof Element && active.closest('.annotation-font-menu'))
            return
          void commit()
        })
      }}
      onPointerMove={moveGesture}
      onPointerUp={endGesture}
      onPointerCancel={endGesture}
    >
      {editing && (
        <div
          className="absolute z-2 flex h-7 items-center gap-1 rounded-md border border-panel-border bg-panel px-1 shadow-pb-float"
          style={{
            left: toolbarLeft,
            top: toolbarBelow
              ? 'calc(100% + 4px)'
              : -32,
          }}
          onClick={event => event.stopPropagation()}
        >
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            className="cursor-grab rounded-full text-faint active:cursor-grabbing"
            aria-label="拖动移动文字框"
            title="拖动移动"
            onPointerDown={event => beginGesture('move', event)}
          >
            <Grip />
          </Button>
          <Select
            value={String(fontSize)}
            options={fontOptions}
            onChange={changeFontSize}
            ariaLabel="文字字号"
            triggerClassName="h-6 w-18 border-0 bg-transparent px-1 py-0 text-xs shadow-none hover:bg-hover"
            contentClassName="annotation-font-menu min-w-20"
          />
          <div className="flex items-center gap-0.5">
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              className="rounded-full"
              aria-label="选择文字颜色"
              aria-expanded={colorOptionsOpen}
              title="选择文字颜色"
              onPointerDown={event => event.stopPropagation()}
              onClick={(event) => {
                event.stopPropagation()
                setColorOptionsOpen(open => !open)
              }}
            >
              <span className="size-3.5 rounded-full ring-1 ring-black/10" style={{ backgroundColor: color }} />
            </Button>
            {colorOptionsOpen && (
              <div className="flex items-center gap-0.5 border-l border-panel-border pl-1">
                {palette.map(option => (
                  <Button
                    key={option.c}
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    className={cn('rounded-full', option.c === color && 'bg-selected')}
                    aria-label={option.desc || option.c}
                    aria-pressed={option.c === color}
                    title={option.desc || option.c}
                    onPointerDown={event => event.stopPropagation()}
                    onClick={(event) => {
                      event.stopPropagation()
                      void changeColor(option.c)
                      setColorOptionsOpen(false)
                    }}
                  >
                    <span
                      className={cn(
                        'size-3.5 rounded-full ring-1 ring-black/10',
                        option.c === color && 'ring-2 ring-accent-line ring-offset-1 ring-offset-panel',
                      )}
                      style={{ backgroundColor: option.c }}
                    />
                  </Button>
                ))}
              </div>
            )}
          </div>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            className="rounded-full text-faint"
            aria-label="删除文字标注"
            title="删除文字标注"
            onPointerDown={(event) => {
              event.preventDefault()
              event.stopPropagation()
            }}
            onClick={(event) => {
              event.stopPropagation()
              if (isNew) {
                onCancel(annotation.id, true)
                return
              }
              onDelete(annotation.id)
              onCancel(annotation.id, false)
            }}
          >
            <X />
          </Button>
        </div>
      )}
      {editing
        ? (
            <Textarea
              ref={inputRef}
              key={`${annotation.id}-editing`}
              size="bare"
              className="block min-h-0 w-full resize-none border-0 bg-transparent px-2 py-1.5 leading-snug wrap-break-word text-inherit outline-none focus-visible:ring-0"
              style={{
                height: 'auto',
                maxHeight: Math.max(1, (1 - rect.y) * pageSize.h),
                color: textColor,
                fontSize: 'inherit',
                boxSizing: 'border-box',
                overflow: 'hidden',
              }}
              rows={1}
              defaultValue={segmentText(segment)}
              placeholder="输入文字"
              onClick={event => event.stopPropagation()}
              onChange={(event) => {
                const input = event.currentTarget
                input.style.height = 'auto'
                input.style.height = `${Math.min(input.scrollHeight, Math.max(1, (1 - rect.y) * pageSize.h))}px`
                if (isNew)
                  onDraftChange(annotation.id, segmentFromElement(input.value))
              }}
              onKeyDown={(event) => {
                if (event.key === 'Escape') {
                  event.preventDefault()
                  setMovingRect(null)
                  setFontSizeOverride(null)
                  setColorOptionsOpen(false)
                  onCancel(annotation.id, isNew)
                }
              }}
            />
          )
        : (
            <div
              className="w-full px-2 py-1.5 leading-snug wrap-break-word whitespace-pre-wrap"
              style={{
                color: textColor,
                fontSize: `${fontSize * PT_TO_CSS_PX * scale}px`,
                lineHeight: 1.45,
                boxSizing: 'border-box',
              }}
            >
              {segmentText(segment)}
            </div>
          )}
      {editing && (
        <Button
          type="button"
          variant="ghost"
          size="icon-2xs"
          className="absolute right-0 bottom-0 z-3 cursor-nwse-resize rounded text-faint opacity-45 shadow-none transition-opacity hover:opacity-100"
          aria-label="左右调整文字框宽度，上下缩放字号"
          title="左右拖动调宽 · 上下拖动缩放字号"
          onPointerDown={event => beginGesture('resize', event)}
        >
          <MoveDiagonal2 />
        </Button>
      )}
    </div>
  )
}

export default function TextAnnotationLayer({
  annotations,
  pageNumber,
  size,
  scale,
  wrapRef,
  active,
  visible,
  color,
  colors,
  onCreate,
  onUpdate,
  onDelete,
}: {
  annotations: Annotation[]
  pageNumber: number
  size: { w: number, h: number }
  scale: number
  wrapRef: RefObject<HTMLDivElement | null>
  active: boolean
  visible: boolean
  color: string
  colors: AnnColor[]
  onCreate: (segment: AnnotationSegment, color: string) => Promise<Annotation | null>
  onUpdate: (id: string, patch: { color?: string, segments?: AnnotationSegment[] }) => Promise<boolean> | void
  onDelete: (id: string) => void
}) {
  const [editingId, setEditingId] = useState<string | null>(null)
  const [draft, setDraft] = useState<{ segment: AnnotationSegment, color: string } | null>(null)
  const draftOpenRef = useRef(false)
  const suppressNextPlacementRef = useRef(false)
  const pageAnnotations = annotations
    .filter(annotation => annotation.kind === 'text')
    .map(annotation => ({
      annotation,
      segment: annotation.segments?.find(segment =>
        !!segment
        && typeof segment === 'object'
        && segment.page === pageNumber
        && segmentRect(segment),
      ),
    }))
    .filter((item): item is { annotation: Annotation, segment: AnnotationSegment } => !!item.segment)

  const placeText = (event: MouseEvent<HTMLDivElement>) => {
    if (suppressNextPlacementRef.current) {
      suppressNextPlacementRef.current = false
      return
    }
    if (!active || event.target !== event.currentTarget || draftOpenRef.current)
      return
    event.preventDefault()
    event.stopPropagation()
    const page = wrapRef.current?.getBoundingClientRect()
    if (!page || page.width <= 0 || page.height <= 0)
      return
    const width = Math.min(280 * scale, page.width)
    const height = Math.min(DEFAULT_FONT_SIZE * PT_TO_CSS_PX * scale * 1.45 + 12, page.height)
    const x = clamp((event.clientX - page.left) / page.width, 0, 1 - width / page.width)
    const y = clamp((event.clientY - page.top) / page.height, 0, 1 - height / page.height)
    const segment: AnnotationSegment = {
      page: pageNumber,
      quads: [
        {
          x,
          y,
          w: width / page.width,
          h: height / page.height,
        },
      ],
      text: '',
      fontSize: DEFAULT_FONT_SIZE,
    }
    draftOpenRef.current = true
    setDraft({
      segment,
      color: safeAnnotationColor(color),
    })
    setEditingId(DRAFT_ID)
  }

  const save = async (id: string, segment: AnnotationSegment): Promise<boolean> => {
    if (id === DRAFT_ID) {
      setDraft(current => current
        ? { ...current, segment }
        : current)
      if (!segment.text?.trim() || !draft)
        return false
      const annotation = await onCreate(segment, draft.color)
      if (!annotation)
        return false
      draftOpenRef.current = false
      setDraft(null)
      setEditingId(current => current === id
        ? null
        : current)
      return true
    }
    return (await onUpdate(id, {
      segments: [segment],
    })) !== false
  }

  const updateColor = async (id: string, nextColor: string): Promise<boolean> => {
    if (id === DRAFT_ID) {
      setDraft(current => current
        ? { ...current, color: nextColor }
        : current)
      return true
    }
    return (await onUpdate(id, { color: nextColor })) !== false
  }

  const cancel = (id: string, isNew: boolean) => {
    setEditingId(current => current === id
      ? null
      : current)
    if (id === DRAFT_ID && isNew) {
      draftOpenRef.current = false
      setDraft(null)
    }
  }

  const updateDraft = (id: string, segment: AnnotationSegment) => {
    if (id === DRAFT_ID) {
      setDraft(current => current
        ? { ...current, segment }
        : current)
    }
  }

  return (
    <div
      className="absolute inset-0 z-4"
      style={{
        cursor: active ? 'text' : undefined,
        pointerEvents: active || editingId
          ? 'auto'
          : 'none',
      }}
      onClick={placeText}
      onPointerDown={(event) => {
        suppressNextPlacementRef.current = false
        if (active && editingId && event.target === event.currentTarget)
          suppressNextPlacementRef.current = true
        if (active)
          event.stopPropagation()
      }}
      onMouseDown={(event) => {
        if (active)
          event.stopPropagation()
      }}
      onMouseMove={(event) => {
        if (active)
          event.stopPropagation()
      }}
      onMouseUp={(event) => {
        if (active)
          event.stopPropagation()
      }}
    >
      {pageAnnotations.map(({ annotation, segment }) => (
        (visible || editingId === annotation.id) && (
          <TextAnnotationBox
            key={annotation.id}
            annotation={annotation}
            segment={segment}
            colors={colors}
            size={size}
            scale={scale}
            wrapRef={wrapRef}
            editing={editingId === annotation.id}
            isNew={false}
            onEdit={setEditingId}
            onSave={save}
            onDraftChange={updateDraft}
            onColorChange={updateColor}
            onCancel={cancel}
            onDelete={onDelete}
          />
        )
      ))}
      {draft && (
        <TextAnnotationBox
          annotation={{
            id: DRAFT_ID,
            attachmentId: '',
            page: pageNumber,
            color: draft.color,
            kind: 'text',
            segments: [draft.segment],
          }}
          segment={draft.segment}
          colors={colors}
          size={size}
          scale={scale}
          wrapRef={wrapRef}
          editing={editingId === DRAFT_ID}
          isNew
          onEdit={setEditingId}
          onSave={save}
          onDraftChange={updateDraft}
          onColorChange={updateColor}
          onCancel={cancel}
          onDelete={onDelete}
        />
      )}
    </div>
  )
}
