import type { AttachEntry, RowProps } from '@renderer/features/papers/components/PaperListRow'
import type { TableRow } from '@renderer/features/papers/components/PaperTableModel'
import type { PaperWindow } from '@renderer/features/papers/hooks/usePaperWindow'
import type { DownloadTask } from '@renderer/store/downloads'
import type { Ref } from 'react'
import { PaperRowContent, ROW_HEIGHT } from '@renderer/features/papers/components/PaperListRow'
import { PaperTableModel } from '@renderer/features/papers/components/PaperTableModel'
import { PAPER_PAGE_SIZE } from '@renderer/features/papers/hooks/usePaperWindow'
import { isUiMotionReduced } from '@renderer/lib/motion'
import { useCallback, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react'

/**
 * @description 论文表格的键盘导航接口。
 */
export interface PaperTableHandle {
  scrollToPaper: (index: number, align: 'start' | 'end' | 'auto', focusId?: string) => void
}

/**
 * @description 一次绘制所需的行、滚动范围及锚点补偿。
 */
interface Frame {
  rows: TableRow[]
  height: number
  scroll?: { from: number, to: number }
}

const CONTENT_STYLE = { height: ROW_HEIGHT }
const INITIAL_FRAME: Frame = { rows: [], height: 0 }

export default function PaperTable({
  viewport,
  win,
  resetKey,
  expanded,
  attachments,
  tasks,
  folderState,
  actions,
  tableRef,
}: {
  viewport: HTMLDivElement | null
  win: PaperWindow
  resetKey: string
  expanded: ReadonlySet<string>
  attachments: Readonly<Partial<Record<string, AttachEntry>>>
  tasks: Readonly<Partial<Record<string, DownloadTask[]>>>
  folderState: Map<string, Set<string>>
  actions: Omit<RowProps, 'row' | 'style' | 'ariaAttributes' | 'exiting' | 'onToggleAttachmentFolder'>
  tableRef: Ref<PaperTableHandle>
}) {
  const [model] = useState(() => new PaperTableModel(folderState))
  const [frame, setFrame] = useState(INITIAL_FRAME)
  const bodyRef = useRef<HTMLDivElement>(null)
  const frameRequestRef = useRef(0)
  const focusPaperRef = useRef<string | undefined>(undefined)
  const lastRangeRef = useRef<{ key: string, start: number, end: number } | null>(null)
  const lastKeyRef = useRef<string | undefined>(undefined)
  const { paperAt, total, paperIndexes, queryKey, ensureRange } = win

  const paint = useCallback((top?: number) => {
    if (!viewport)
      return
    const from = viewport.scrollTop
    const height = viewport.clientHeight
    const to = Math.min(Math.max(0, top ?? from), Math.max(0, model.totalHeight - height))
    setFrame({
      height: model.totalHeight,
      rows: model.rows(to, to + height),
      scroll: Math.abs(to - from) > 0.5
        ? { from, to }
        : undefined,
    })
    if (!model.totalHeight || height <= 0)
      return
    const start = Math.floor(model.paperIndexAt(to) / PAPER_PAGE_SIZE)
    const end = Math.floor(model.paperIndexAt(to + height) / PAPER_PAGE_SIZE)
    const previous = lastRangeRef.current
    if (previous?.key === queryKey && previous.start === start && previous.end === end)
      return
    lastRangeRef.current = { key: queryKey, start, end }
    ensureRange((start - 2) * PAPER_PAGE_SIZE, (end + 1) * PAPER_PAGE_SIZE)
  }, [ensureRange, model, queryKey, viewport])

  const schedule = useCallback(function schedule() {
    if (!viewport || frameRequestRef.current)
      return
    frameRequestRef.current = requestAnimationFrame((now) => {
      frameRequestRef.current = 0
      if (model.animating) {
        const anchor = model.anchor(viewport.scrollTop)
        model.step(now, isUiMotionReduced())
        paint(anchor && model.resolveAnchor(anchor.location, anchor.inset))
      }
      else {
        paint()
      }
      if (model.animating)
        schedule()
    })
  }, [model, paint, viewport])

  useLayoutEffect(() => {
    if (!viewport)
      return
    let height = viewport.clientHeight
    const observer = new ResizeObserver(() => {
      if (height === viewport.clientHeight)
        return
      height = viewport.clientHeight
      schedule()
    })
    observer.observe(viewport)
    viewport.addEventListener('scroll', schedule, { passive: true })
    return () => {
      observer.disconnect()
      viewport.removeEventListener('scroll', schedule)
      cancelAnimationFrame(frameRequestRef.current)
      frameRequestRef.current = 0
    }
  }, [schedule, viewport])

  useLayoutEffect(() => {
    if (!viewport)
      return
    const reset = lastKeyRef.current !== resetKey
    const anchor = reset
      ? undefined
      : model.anchor(viewport.scrollTop)
    if (reset || model.totalHeight === 0)
      lastRangeRef.current = null
    lastKeyRef.current = resetKey
    model.sync(win, expanded, attachments, tasks, isUiMotionReduced(), performance.now())
    paint(reset
      ? 0
      : anchor && model.resolveAnchor(anchor.location, anchor.inset))
    if (model.animating)
      schedule()
    // 查询窗口对象每次渲染都会重新装配，只比较影响行索引的字段。
    // eslint-disable-next-line react/exhaustive-deps
  }, [
    attachments,
    expanded,
    model,
    paint,
    paperAt,
    paperIndexes,
    resetKey,
    schedule,
    tasks,
    total,
    viewport,
  ])

  useLayoutEffect(() => {
    if (!viewport)
      return
    if (frame.scroll && Math.abs(viewport.scrollTop - frame.scroll.from) <= 1) {
      viewport.scrollTop = frame.scroll.to
    }
    const id = focusPaperRef.current
    if (id) {
      const element = bodyRef.current?.querySelector<HTMLElement>(`[role="button"][aria-expanded][data-paper-id="${CSS.escape(id)}"]`)
      if (element) {
        focusPaperRef.current = undefined
        element.focus({ preventScroll: true })
      }
    }
  }, [frame, viewport])

  useImperativeHandle(tableRef, (): PaperTableHandle => ({
    scrollToPaper(index, align, focusId) {
      if (!viewport || index < 0 || index >= total)
        return
      const top = model.paperTop(index)
      const bottom = align === 'end'
        ? model.paperTop(index + 1)
        : top + ROW_HEIGHT
      const current = viewport.scrollTop
      const height = viewport.clientHeight
      const next = align === 'start' || (align === 'auto' && top < current)
        ? top
        : align === 'end' || bottom > current + height
          ? bottom - height
          : current
      focusPaperRef.current = focusId
      viewport.scrollTop = next
      paint()
    },
  }), [model, paint, total, viewport])

  const toggleFolder = useCallback((id: string, path: string) => {
    if (!viewport)
      return
    const anchor = model.anchor(viewport.scrollTop)
    model.toggleFolder(id, path, isUiMotionReduced(), performance.now())
    paint(anchor && model.resolveAnchor(anchor.location, anchor.inset))
    if (model.animating)
      schedule()
  }, [model, paint, schedule, viewport])

  return (
    <div ref={bodyRef} className="relative w-full" style={{ height: frame.height, overflowAnchor: 'none' }}>
      {frame.rows.map(({ key, row, top, height, exiting }) => (
        <div
          key={key}
          inert={exiting || undefined}
          className="absolute inset-x-0 top-0 overflow-hidden"
          style={{
            height,
            transform: `translateY(${top}px)`,
            opacity: Math.min(1, height / ROW_HEIGHT),
          }}
        >
          <PaperRowContent {...actions} row={row} style={CONTENT_STYLE} exiting={exiting} onToggleAttachmentFolder={toggleFolder} />
        </div>
      ))}
    </div>
  )
}
