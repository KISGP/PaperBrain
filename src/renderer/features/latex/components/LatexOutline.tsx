import ScrollPane from '@renderer/components/ui/ScrollPane'
import { type OutlineEntry } from '@renderer/features/latex/lib/latexAnalysis'
import { cn } from '@renderer/lib/cn'
import { LatexOutline as skin } from '@renderer/themes/parts/latex'
import { ChevronRight, Image, Sigma, Table2, Tag } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useStore } from 'zustand'
import { type StoreApi } from 'zustand/vanilla'

/**
 * @description 大纲光标偏移的订阅源；由工作区在编辑器光标移动时写入，避免整棵组件树上抛。
 */
export type LatexOutlineCursorStore = StoreApi<{ offset: number }>

/**
 * @description 按文档顺序建立章节索引。
 */
function sectionOffsets(entries: OutlineEntry[]): number[] {
  const offsets: number[] = []
  const visit = (list: OutlineEntry[]): void => {
    for (const entry of list) {
      if (entry.kind === 'section')
        offsets.push(entry.offset)
      visit(entry.children)
    }
  }
  visit(entries)
  return offsets.sort((a, b) => a - b)
}

function KindIcon({ entry }: { entry: OutlineEntry }) {
  if (entry.kind === 'label')
    return <Tag size={13} className={cn('flex-none', skin.Tag)} />
  if (entry.kind === 'float') {
    return entry.env?.startsWith('table')
      ? <Table2 size={13} className={cn('flex-none', skin.Table2)} />
      : <Image size={13} className={cn('flex-none', skin.Image)} />
  }
  if (entry.kind === 'math')
    return <Sigma size={13} className={cn('flex-none', skin.Sigma)} />
  return null
}

function OutlineRows({
  entries,
  onJump,
  depth,
  collapsedSet,
  onToggle,
  activeOffset,
}: {
  entries: OutlineEntry[]
  onJump: (entry: OutlineEntry) => void
  depth: number
  collapsedSet: Set<number>
  onToggle: (offset: number) => void
  activeOffset: number | null
}) {
  return (
    <>
      {entries.map(entry => (
        <OutlineRow
          key={entry.offset}
          entry={entry}
          onJump={onJump}
          depth={depth}
          collapsedSet={collapsedSet}
          onToggle={onToggle}
          activeOffset={activeOffset}
        />
      ))}
    </>
  )
}

function OutlineRow({
  entry,
  onJump,
  depth,
  collapsedSet,
  onToggle,
  activeOffset,
}: {
  entry: OutlineEntry
  onJump: (entry: OutlineEntry) => void
  depth: number
  collapsedSet: Set<number>
  onToggle: (offset: number) => void
  activeOffset: number | null
}) {
  const hasChildren = entry.children.length > 0
  const collapsed = collapsedSet.has(entry.offset)
  const active = activeOffset !== null && entry.kind === 'section' && entry.offset === activeOffset
  return (
    <>
      <div
        data-offset={entry.offset}
        role="button"
        tabIndex={-1}
        className={cn(
          'group flex items-center',
          skin.action,
          active
            ? ['cursor-pointer', skin.divBgAccent]
            : 'cursor-pointer',
        )}
        style={{ paddingLeft: 6 + depth * 14 }}
        onClick={() => onJump(entry)}
        title={entry.title}
      >
        {hasChildren
          ? (
              <button
                type="button"
                className={cn('flex flex-none items-center justify-center', skin.action2)}
                aria-label={collapsed ? '展开' : '收起'}
                onClick={(event) => {
                  event.stopPropagation()
                  onToggle(entry.offset)
                }}
              >
                <ChevronRight size={13} className={cn(skin.ChevronRight, !collapsed && skin.ChevronRight2)} />
              </button>
            )
          : <span className={cn('flex-none', skin.label)} aria-hidden />}
        <KindIcon entry={entry} />
        <span className={cn('min-w-0 flex-1', skin.label2)}>{entry.title}</span>
      </div>
      {hasChildren && !collapsed
        ? (
            <OutlineRows
              entries={entry.children}
              onJump={onJump}
              depth={depth + 1}
              collapsedSet={collapsedSet}
              onToggle={onToggle}
              activeOffset={activeOffset}
            />
          )
        : null}
    </>
  )
}

/**
 * @description LaTeX 工作区文件列的「大纲」模式：当前文件的章节/标签/浮动体/公式环境树，点击跳转、光标跟随高亮。
 */
export default function LatexOutline({
  entries,
  cursorStore,
  onJump,
}: {
  entries: OutlineEntry[]
  cursorStore: LatexOutlineCursorStore
  onJump: (entry: OutlineEntry) => void
}) {
  const offsets = useMemo(() => sectionOffsets(entries), [entries])
  const activeOffset = useStore(cursorStore, (state) => {
    let low = 0
    let high = offsets.length
    while (low < high) {
      const mid = (low + high) >>> 1
      if (offsets[mid] <= state.offset)
        low = mid + 1
      else high = mid
    }
    return offsets[low - 1] ?? null
  })
  const [collapsedSet, setCollapsedSet] = useState(() => new Set<number>())
  const containerRef = useRef<HTMLDivElement | null>(null)
  const lastAutoScrolledRef = useRef<number | null>(null)

  useEffect(() => {
    if (activeOffset === null || lastAutoScrolledRef.current === activeOffset)
      return
    lastAutoScrolledRef.current = activeOffset
    containerRef.current
      ?.querySelector<HTMLElement>(`[data-offset="${activeOffset}"]`)
      ?.scrollIntoView({ block: 'nearest' })
  }, [activeOffset])

  if (entries.length === 0) {
    return (
      <div className={cn('flex size-full flex-col items-center justify-center text-center', skin.container)}>
        <div className={skin.hint} aria-live="polite">
          暂无大纲条目
        </div>
      </div>
    )
  }
  return (
    <ScrollPane viewportRef={containerRef} className={cn('size-full flex-none', skin.ScrollPane)} viewportClassName={`[&>div]:flex! [&>div]:flex-col ${skin.ScrollPane2}`}>
      <OutlineRows
        entries={entries}
        onJump={onJump}
        depth={0}
        collapsedSet={collapsedSet}
        onToggle={(offset) => {
          setCollapsedSet((current) => {
            const next = new Set(current)
            if (next.has(offset))
              next.delete(offset)
            else next.add(offset)
            return next
          })
        }}
        activeOffset={activeOffset}
      />
    </ScrollPane>
  )
}
