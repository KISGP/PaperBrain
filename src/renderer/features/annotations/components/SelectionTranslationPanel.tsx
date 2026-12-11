import { Button } from '@renderer/components/ui/Button'
import { addWordbookEntry } from '@renderer/features/wordbook/lib/addEntry'
import { cn } from '@renderer/lib/cn'
import { BookmarkPlus, Languages, Pin, RotateCw, X } from 'lucide-react'
import { type PointerEvent as ReactPointerEvent, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'

const MIN_WIDTH = 220
const MIN_HEIGHT = 140

/**
 * @description 浮动译文面板的阅读视口位置。
 */
interface Position { left: number, top: number }

/**
 * @description 浮动译文面板的可调整尺寸。
 */
interface Size { width: number, height: number }

export default function SelectionTranslationPanel({
  request,
  pinned,
  onPinnedChange,
  onClose,
}: {
  request: {
    id: number
    text: string
    anchor: { x: number, top: number, bottom: number }
  }
  pinned: boolean
  onPinnedChange: (pinned: boolean) => void
  onClose: () => void
}) {
  const [translationResult, setTranslationResult] = useState<{
    requestId: number
    value: {
      status: 'loading' | 'ok' | 'error'
      text: string
      result?: string
    }
  }>(() => ({
    requestId: request.id,
    value: { status: 'loading', text: request.text },
  }))
  const translation = translationResult.requestId === request.id
    ? translationResult.value
    : { status: 'loading' as const, text: request.text }
  const [retryCount, setRetryCount] = useState(0)
  const [position, setPosition] = useState<Position | null>(null)
  const [size, setSize] = useState<Size>({ width: 288, height: 288 })
  const panelRef = useRef<HTMLDivElement>(null)
  const dragRef = useRef<{
    pointerId: number
    offsetX: number
    offsetY: number
  } | null>(null)
  const pinnedRef = useRef(pinned)
  const sizeRef = useRef(size)
  pinnedRef.current = pinned
  sizeRef.current = size

  useEffect(() => {
    let active = true
    setTranslationResult({
      requestId: request.id,
      value: { status: 'loading', text: request.text },
    })
    void window.api
      .translateSelection(request.text)
      .then((result) => {
        if (!active)
          return
        if (result.ok && result.text) {
          setTranslationResult({
            requestId: request.id,
            value: { status: 'ok', text: request.text, result: result.text },
          })
        }
        else {
          setTranslationResult({
            requestId: request.id,
            value: {
              status: 'error',
              text: request.text,
              result: result.error || '翻译失败',
            },
          })
        }
      })
      .catch((error) => {
        if (!active)
          return
        setTranslationResult({
          requestId: request.id,
          value: {
            status: 'error',
            text: request.text,
            result: String((error as Error)?.message || error),
          },
        })
      })
    return () => {
      active = false
    }
  }, [request.id, request.text, retryCount])

  useLayoutEffect(() => {
    if (pinnedRef.current)
      return
    const rect = panelRef.current?.getBoundingClientRect()
    if (!rect)
      return
    const width = rect.width || sizeRef.current.width
    const height = rect.height || sizeRef.current.height
    const margin = 8
    const left = Math.max(
      margin,
      Math.min(request.anchor.x - width / 2, window.innerWidth - width - margin),
    )
    const below = request.anchor.bottom + margin
    const above = request.anchor.top - height - margin
    const preferredTop
      = below + height <= window.innerHeight - margin || above < margin
        ? below
        : above
    const top = Math.max(
      margin,
      Math.min(preferredTop, window.innerHeight - height - margin),
    )
    setPosition({ left, top })
  }, [request.id, request.anchor])

  useEffect(() => {
    const panel = panelRef.current
    if (!panel)
      return
    const fitToViewport = () => {
      const rect = panel.getBoundingClientRect()
      const nextSize = {
        width: Math.max(MIN_WIDTH, Math.round(rect.width)),
        height: Math.max(MIN_HEIGHT, Math.round(rect.height)),
      }
      setSize(current =>
        current.width === nextSize.width && current.height === nextSize.height
          ? current
          : nextSize,
      )
      setPosition((current) => {
        if (!current)
          return current
        const margin = 8
        return {
          left: Math.max(
            margin,
            Math.min(current.left, window.innerWidth - nextSize.width - margin),
          ),
          top: Math.max(
            margin,
            Math.min(current.top, window.innerHeight - nextSize.height - margin),
          ),
        }
      })
    }
    const observer = new ResizeObserver(fitToViewport)
    observer.observe(panel)
    window.addEventListener('resize', fitToViewport)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', fitToViewport)
    }
  }, [])

  const clampPosition = (left: number, top: number): Position => {
    const margin = 8
    return {
      left: Math.max(
        margin,
        Math.min(left, window.innerWidth - sizeRef.current.width - margin),
      ),
      top: Math.max(
        margin,
        Math.min(top, window.innerHeight - sizeRef.current.height - margin),
      ),
    }
  }

  const startDrag = (event: ReactPointerEvent<HTMLSpanElement>) => {
    if (event.button !== 0 || !position)
      return
    event.preventDefault()
    event.currentTarget.setPointerCapture(event.pointerId)
    dragRef.current = {
      pointerId: event.pointerId,
      offsetX: event.clientX - position.left,
      offsetY: event.clientY - position.top,
    }
  }

  const moveDrag = (event: ReactPointerEvent<HTMLSpanElement>) => {
    const drag = dragRef.current
    if (!drag || drag.pointerId !== event.pointerId)
      return
    setPosition(
      clampPosition(event.clientX - drag.offsetX, event.clientY - drag.offsetY),
    )
  }

  const endDrag = (event: ReactPointerEvent<HTMLSpanElement>) => {
    if (dragRef.current?.pointerId !== event.pointerId)
      return
    dragRef.current = null
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId)
    }
  }

  const addToWordbook = async () => {
    await addWordbookEntry(translation.text, translation.result ?? '')
  }

  const retryTranslation = () => {
    setTranslationResult({
      requestId: request.id,
      value: { status: 'loading', text: request.text },
    })
    setRetryCount(count => count + 1)
  }

  return createPortal(
    <div
      ref={panelRef}
      role="dialog"
      aria-label="划词翻译"
      className="fixed z-100 flex flex-col rounded-lg border border-panel-border bg-panel text-text shadow-pb-float"
      style={{
        left: position?.left ?? 8,
        top: position?.top ?? 8,
        width: size.width,
        height: size.height,
        minWidth: MIN_WIDTH,
        minHeight: MIN_HEIGHT,
        maxWidth: 'calc(100vw - 16px)',
        maxHeight: 'calc(100vh - 16px)',
        resize: 'both',
        overflow: 'hidden',
        visibility: position ? 'visible' : 'hidden',
      }}
      onMouseDown={event => event.stopPropagation()}
      onMouseUp={event => event.stopPropagation()}
      onClick={event => event.stopPropagation()}
    >
      <div className="flex h-9 flex-none items-center gap-1 border-b border-hairline px-2">
        <span
          className="flex min-w-0 flex-1 cursor-grab touch-none items-center gap-1.5 text-sm text-muted select-none active:cursor-grabbing"
          onPointerDown={startDrag}
          onPointerMove={moveDrag}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
        >
          <Languages size={14} />
          划词翻译
        </span>
        <Button
          variant="ghost"
          type="button"
          size="icon-sm"
          className={cn('rounded-md', pinned && 'text-accent')}
          title={pinned ? '取消固定' : '固定面板'}
          aria-label={pinned ? '取消固定面板' : '固定面板'}
          aria-pressed={pinned}
          onClick={() => onPinnedChange(!pinned)}
        >
          <Pin />
        </Button>
        <Button
          variant="ghost"
          type="button"
          size="icon-sm"
          className="rounded-md"
          title="关闭"
          aria-label="关闭翻译面板"
          onClick={onClose}
        >
          <X />
        </Button>
      </div>
      <div className="min-h-0 flex-1 overflow-auto px-3 py-2 text-base leading-relaxed whitespace-pre-wrap select-text">
        {translation.status === 'loading'
          ? '翻译中…'
          : translation.result}
      </div>
      {translation.status === 'ok' && (
        <div className="flex flex-none justify-end border-t border-hairline px-2 py-1">
          <Button
            variant="ghost"
            type="button"
            size="icon-sm"
            className="rounded-md"
            title="收藏到词句收藏"
            aria-label="收藏到词句收藏"
            onClick={() => void addToWordbook()}
          >
            <BookmarkPlus />
          </Button>
        </div>
      )}
      {translation.status === 'error' && (
        <div className="flex flex-none justify-end border-t border-hairline px-2 py-1">
          <Button
            variant="ghost"
            type="button"
            size="sm"
            title="重试翻译"
            aria-label="重试划词翻译"
            onClick={retryTranslation}
          >
            <RotateCw />
            重试
          </Button>
        </div>
      )}
    </div>,
    document.body,
  )
}
