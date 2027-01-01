/**
 * @description 论文卡片与首页网格共用条目操作，多选由工具栏「多选」按钮进入，
 * 下载状态显示在行右端。各布局共用同一份排序、筛选结果；
 * 文字列表动态测量行高，封面网格按索引渲染可视区，两者共用覆盖式滚动容器。
 */

import type React from 'react'
import * as ContextMenu from '@radix-ui/react-context-menu'
import { Button } from '@renderer/components/ui/Button'
import Checkbox from '@renderer/components/ui/Checkbox'
import MathText from '@renderer/components/ui/MathText'
import ScrollPane from '@renderer/components/ui/ScrollPane'
import VirtualGrid, { type VirtualGridHandle } from '@renderer/components/widget/VirtualGrid'
import PaperCover from '@renderer/features/papers/components/PaperCover'
import PaperFlipCover from '@renderer/features/papers/components/PaperFlipCover'
import { PaperMenuItems } from '@renderer/features/papers/components/PaperMenuItems'
import { type PaperTableHandle } from '@renderer/features/papers/components/PaperTable'
import { type PaperWindow } from '@renderer/features/papers/hooks/usePaperWindow'
import { openDefaultAttachment } from '@renderer/features/papers/lib/openDefaultAttachment'
import { dateTextOf } from '@renderer/features/papers/lib/paper'
import { cn } from '@renderer/lib/cn'
import { gridLayout } from '@renderer/lib/gridLayout'
import { usedRootFontSize } from '@renderer/lib/rootFontSize'
import { DOWNLOAD_KIND_NOUNS, type DownloadTask, tasksByPaper, useDownloads } from '@renderer/store/downloads'
import { useUiStore } from '@renderer/store/store'
import { PaperCardList as skin } from '@renderer/themes/parts/papers'
import { MENU_PANEL_CLS } from '@renderer/themes/shared/menu'
import Surface from '@renderer/themes/Surface'
import { authorsSummary, authorsText } from '@shared/lib/paperOrder'
import { type Paper } from '@shared/types'
import { Pin, X } from 'lucide-react'
import { type ComponentType, type CSSProperties, memo, type Ref, useCallback, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from 'react'
import toast from 'react-hot-toast'
import { List, type ListImperativeAPI, useDynamicRowHeight } from 'react-window'

/**
 * @description react-window v2 的 List 泛型较重，按运行时用法透传（与项目其余列表一致）。
 */
const ListAny = List as unknown as ComponentType<Record<string, unknown>>

/**
 * @description 卡片行高的 rem 估算，仅用于尚未测量的行；实测值由 useDynamicRowHeight 接管。
 */
const CARD_HEIGHT_ESTIMATE_REM = 4.79

/**
 * @description 相邻卡片的行间距（px）：计入行盒，随行高一起被测量。
 */
const CARD_GAP = 1

/**
 * @description 滚动方向的过扫描行数，避免快速滚动时露出空白。
 */
const OVERSCAN = 6

interface RowRange {
  startIndex: number
  stopIndex: number
}

export interface PaperCardListProps {
  // 网格使用窗口索引处理换行、定位与方向键。
  grid?: PaperWindow
  // 仅网格布局启用封面翻转。
  gridCover3d: boolean
  /** 列表滚动容器就绪时通知定位控制器。 */
  viewportRef?: (element: HTMLDivElement | null) => void
  /** 论文定位使用的滚动接口。 */
  listRef?: Ref<PaperTableHandle>
  /** 筛选后的全库总数（滚动条与行数按它撑开） */
  total: number
  /** 取某索引的论文行；尚未加载返回 null（该行渲染骨架） */
  paperAt: (index: number) => Paper | null
  /** 可视区变化时补请求覆盖区间 */
  ensureRange: (start: number, end: number) => void
  /** 当前选中（打开详情）的论文 id */
  selId: string | null
  /** 选中某篇论文（打开右侧详情） */
  onPaperClick: (id: string) => void
  /** 分组字典（右键「加入分组」子菜单来源） */
  groups: Array<{ id: string, name: string }>
  /** 勾/取消某分组（与表格右键菜单一致） */
  onToggleGroup: (p: Paper, groupId: string, joined: boolean) => void
  /** 把论文移出当前分组（仅分组视图传入） */
  onRemoveFromGroup?: (p: Paper) => void
  /** 删除论文前由列表统一确认。 */
  onDeletePaper?: (p: Paper) => void
  /** 切换论文置顶状态。 */
  onTogglePin?: (p: Paper) => void
  /** 新建 LaTeX 项目并在阅读窗打开工作区。 */
  onCreateLatex?: (id: string) => void
  onCreateOverleaf?: (id: string) => void
  // 论文行右键刷新附件目录。
  onRefreshAttachments?: (id: string) => void | Promise<void>
  // 在资源管理器中打开论文附件根目录。
  onRevealPaperFolder?: (id: string) => void
  /** 多选模式（父级统一控制；缺省不显示复选框） */
  selectMode?: boolean
  /** 行选中判定（父级持有选择态） */
  isSelected?: (id: string) => boolean
  /** 勾选/取消某论文（父级持有） */
  onToggleSelect?: (id: string) => void
}

/**
 * @description 下载状态右端展示：下载中小进度条 + 百分比，失败红字。
 */
function DownloadStatus({
  tasks,
  onCancelAttachmentCopy,
}: {
  tasks: DownloadTask[]
  onCancelAttachmentCopy: (batchId: string) => void
}): React.JSX.Element {
  return (
    <div className={cn('flex flex-none flex-col items-end', skin.container)}>
      {tasks.map((task) => {
        const noun = DOWNLOAD_KIND_NOUNS[task.kind]
        if (task.status === 'error') {
          return (
            <span key={task.id} className={cn('max-w-28', skin.spanTextDangerText)} title={task.error}>
              {noun}
              失败
            </span>
          )
        }
        const pct = task.total > 0
          ? Math.min(100, Math.max(0, (task.received / task.total) * 100))
          : 0
        const batchId = task.kind === 'attachment-copy'
          ? task.batchId
          : undefined
        return (
          <div key={task.id} className={cn('flex items-center', skin.container2)}>
            <div className={cn('flex w-20 flex-col items-end', skin.container2)}>
              <span className={skin.accent}>
                {task.status === 'queued'
                  ? '等待复制'
                  : task.status === 'cancelling'
                    ? '正在取消…'
                    : `${noun}中 · ${Math.round(pct)}%`}
              </span>
              {task.status === 'queued'
                ? null
                : (
                    <span className={cn('h-0.75 w-full overflow-hidden', skin.label)}>
                      <span
                        className={cn('block h-full', skin.spanBgAccent)}
                        style={{ width: `${pct}%` }}
                      />
                    </span>
                  )}
            </div>
            {batchId
              ? (
                  <Button
                    type="button"
                    aria-label={task.status === 'cancelling'
                      ? '正在取消…'
                      : '取消复制'}
                    title={task.status === 'cancelling'
                      ? '正在取消…'
                      : '取消复制'}
                    disabled={task.status === 'cancelling'}
                    variant="ghost"
                    size="icon-xs"
                    className={skin.action}
                    onClick={(event) => {
                      event.stopPropagation()
                      onCancelAttachmentCopy(batchId)
                    }}
                    onKeyDown={event => event.stopPropagation()}
                  >
                    <X />
                  </Button>
                )
              : null}
          </div>
        )
      })}
    </div>
  )
}

/**
 * @description 虚拟列表行数据：index/style 由 List 注入，其余字段经 rowProps 透传（与父级单源）。
 */
interface CardRowData {
  isGrid: boolean
  flipEnabled: boolean
  paperAt: (index: number) => Paper | null
  tasks: Record<string, DownloadTask[]>
  onCancelAttachmentCopy: (batchId: string) => void
  selId: string | null
  onPaperClick: (id: string) => void
  groups: Array<{ id: string, name: string }>
  onToggleGroup: (p: Paper, groupId: string, joined: boolean) => void
  onRemoveFromGroup?: (p: Paper) => void
  onDeletePaper?: (p: Paper) => void
  onTogglePin?: (p: Paper) => void
  onCreateLatex?: (id: string) => void
  onCreateOverleaf?: (id: string) => void
  onRefreshAttachments?: (id: string) => void | Promise<void>
  onRevealPaperFolder?: (id: string) => void
  selectMode: boolean
  isSelected?: (id: string) => boolean
  onToggleSelect?: (id: string) => void
  /** 是否渲染行尾「更多操作」下拉 */
  hasMenu: boolean
  /** 是否挂右键菜单（含「刷新附件」） */
  hasContextMenu: boolean
}

/**
 * @description 虚拟列表行入参。
 */
type CardRowProps = CardRowData & {
  index: number
  style: CSSProperties
  ariaAttributes?: React.AriaAttributes
}

type PaperCardProps = Omit<CardRowProps, 'index' | 'paperAt' | 'tasks' | 'selId' | 'isSelected'> & {
  p: Paper | null
  active: boolean
  checked: boolean
  paperTasks?: DownloadTask[]
}

const PaperCard = memo(({
  isGrid,
  flipEnabled,
  p,
  active,
  checked,
  style,
  ariaAttributes,
  paperTasks,
  onCancelAttachmentCopy,
  onPaperClick,
  groups,
  onToggleGroup,
  onRemoveFromGroup,
  onDeletePaper,
  onTogglePin,
  onCreateLatex,
  onCreateOverleaf,
  onRefreshAttachments,
  onRevealPaperFolder,
  selectMode,
  onToggleSelect,
  hasContextMenu,
}: PaperCardProps): React.JSX.Element | null => {
  // 未加载区段：渲染等高空骨架，保证滚动条与行位置稳定
  if (!p) {
    return (
      <div style={style} aria-hidden className={skin.container3}>
        <div className={cn(skin.divAnimatePulse, isGrid ? 'aspect-[1/1.414]' : 'h-18')} />
      </div>
    )
  }
  const openOnDoubleClick = isGrid && !selectMode && !flipEnabled
  const Title = flipEnabled ? 'button' : 'div'
  const coverClass = cn(
    'flex items-center justify-center overflow-hidden',
    skin.coverClass,
    (active || checked) && skin.coverClass2,
  )
  const body = (
    <div
      data-paper-id={p.id}
      role={flipEnabled ? 'group' : 'button'}
      tabIndex={flipEnabled
        ? -1
        : 0}
      onClick={(event) => {
        if (!isGrid || selectMode || event.detail <= 1)
          onPaperClick(p.id)
      }}
      onDoubleClick={(event) => {
        if (!openOnDoubleClick || (event.target as HTMLElement).closest('button, input, [role="checkbox"]'))
          return
        if (!active)
          onPaperClick(p.id)
        void openDefaultAttachment(p.id)
      }}
      onKeyDown={(e) => {
        if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
          e.preventDefault()
          onPaperClick(p.id)
        }
      }}
      className={cn(
        'group relative cursor-pointer',
        isGrid
          ? 'min-w-0 select-none'
          : ['flex items-center', skin.container4],
        !isGrid && (active ? skin.divBgAccent : skin.action2),
      )}
    >
      {isGrid && (flipEnabled
        ? (
            <PaperFlipCover
              key={p.id}
              paper={p}
              coverClass={coverClass}
              onFlip={() => {
                if (!active)
                  onPaperClick(p.id)
              }}
              onRevealPaperFolder={onRevealPaperFolder}
            />
          )
        : (
            <div className={cn('aspect-[1/1.414]', coverClass)}>
              <PaperCover key={p.id} id={p.id} title={p.title || '无标题'} />
            </div>
          ))}
      {selectMode && onToggleSelect
        ? (
            <div className={isGrid
              ? cn('absolute top-2 left-2 flex', skin.panel)
              : 'contents'}
            >
              <Checkbox
                checked={checked}
                onChange={() => onToggleSelect(p.id)}
                onClick={e => e.stopPropagation()}
                aria-label="选择论文"
              />
            </div>
          )
        : null}
      <div className={isGrid
        ? cn('min-w-0', skin.container5)
        : 'min-w-0 flex-1'}
      >
        <Title
          type={flipEnabled ? 'button' : undefined}
          className={cn(
            'flex min-h-4.5 min-w-0 items-center',
            skin.Title,
            isGrid ? skin.Title2 : skin.Title3,
            flipEnabled && 'w-full cursor-pointer text-left',
          )}
        >
          <span className={cn('min-w-0 flex-1', skin.label2)} title={isGrid ? p.title : undefined}>
            <MathText text={p.title || (isGrid ? '无标题' : '')} />
          </span>
          {p.pinned
            ? (
                <span
                  role="img"
                  aria-label="已置顶"
                  title="已置顶"
                  className={cn('flex flex-none items-center', skin.accent2)}
                >
                  <Pin size={14} aria-hidden="true" />
                </span>
              )
            : null}
        </Title>
        {!isGrid && (
          <>
            <div
              className={cn('min-h-4.5', skin.secondary)}
              title={authorsText(p)}
            >
              {authorsSummary(p.authors)}
            </div>
            <div className={cn('flex min-h-4.5 items-center', skin.hint)}>
              <span className={skin.label3}>{dateTextOf(p)}</span>
              {p.venue
                ? (
                    <>
                      <span className={skin.label4}>·</span>
                      <span className={skin.secondary2}>{p.venue}</span>
                    </>
                  )
                : null}
            </div>
          </>
        )}
      </div>
      {paperTasks?.length
        ? (
            <div className={isGrid
              ? cn('absolute top-2 right-2', skin.panel)
              : 'contents'}
            >
              <DownloadStatus tasks={paperTasks} onCancelAttachmentCopy={onCancelAttachmentCopy} />
            </div>
          )
        : null}
    </div>
  )
  return (
    <div style={style} className={isGrid ? 'min-w-0' : 'pb-px'} {...(ariaAttributes ?? {})}>
      {hasContextMenu
        ? (
            <ContextMenu.Root>
              <ContextMenu.Trigger asChild>{body}</ContextMenu.Trigger>
              <ContextMenu.Portal>
                <ContextMenu.Content className={MENU_PANEL_CLS}>
                  <Surface variant="menu" />
                  <PaperMenuItems
                    M={ContextMenu}
                    p={p}
                    groups={groups}
                    onToggleGroup={onToggleGroup}
                    onRemoveFromGroup={onRemoveFromGroup}
                    onDeletePaper={onDeletePaper}
                    onTogglePin={onTogglePin}
                    onCreateLatex={onCreateLatex}
                    onCreateOverleaf={onCreateOverleaf}
                    onRefreshAttachments={onRefreshAttachments}
                    onRevealPaperFolder={onRevealPaperFolder}
                  />
                </ContextMenu.Content>
              </ContextMenu.Portal>
            </ContextMenu.Root>
          )
        : (
            body
          )}
    </div>
  )
})

/**
 * @description 单张论文卡片行：把 List 注入的 style 应用到最外层节点以承接定位，行盒底部留卡片间距，
 * 行高由动态测量上报。
 */
function CardRow({ index, paperAt, tasks, selId, isSelected, ...props }: CardRowProps) {
  const paper = paperAt(index)
  return (
    <PaperCard
      {...props}
      p={paper}
      active={paper?.id === selId}
      checked={paper
        ? isSelected?.(paper.id) ?? false
        : false}
      paperTasks={paper ? tasks[paper.id] : undefined}
    />
  )
}

const gridCellStyle: CSSProperties = {}

// 封面按纸张比例排版，标题与上边距占 1.75rem，行尾留 16px。
function measurePapers(width: number, rem: number) {
  return gridLayout(width, {
    minWidth: 200,
    gap: 16,
    insetX: 16,
    insetY: 16,
    height: cellWidth => Math.ceil(cellWidth * 1.414 + 1.75 * rem + 16),
  })
}

/**
 * @description 文字卡片动态测量行高，首页网格按可用宽度计算每行篇数和行高。
 * @remarks 行按需挂载，选中态与多选集合由父级持有，离屏行不渲染。
 */
export default function PaperCardList({
  grid,
  gridCover3d,
  viewportRef,
  listRef,
  total,
  paperAt,
  ensureRange,
  selId,
  onPaperClick,
  groups,
  onToggleGroup,
  onRemoveFromGroup,
  onDeletePaper,
  onTogglePin,
  onCreateLatex,
  onCreateOverleaf,
  onRefreshAttachments,
  onRevealPaperFolder,
  selectMode = false,
  isSelected,
  onToggleSelect,
}: PaperCardListProps): React.JSX.Element {
  const tasks = useDownloads(s => s.tasks)
  const cancelCopy = useDownloads(s => s.cancelAttachmentCopy)
  const tasksByPaperId = useMemo(() => tasksByPaper(tasks), [tasks])
  const onCancelAttachmentCopy = useCallback((batchId: string) => {
    void cancelCopy(batchId).catch((error: unknown) => {
      toast.error(String((error as Error)?.message ?? error))
    })
  }, [cancelCopy])
  /** 覆盖式滚动容器的 Viewport：react-window 以它为滚动元素测量可视区 */
  const [viewport, setViewport] = useState<HTMLDivElement | null>(null)
  const isGrid = !!grid
  const flipEnabled = isGrid && gridCover3d
  const gridRef = useRef<VirtualGridHandle>(null)
  const virtualListRef = useRef<ListImperativeAPI>(null)
  const focusPaperRef = useRef<string | undefined>(undefined)
  const handleViewport = useCallback((element: HTMLDivElement | null) => {
    setViewport(element)
    viewportRef?.(element)
  }, [viewportRef])
  const focusRow = useCallback(() => {
    const id = focusPaperRef.current
    if (!viewport || !id)
      return
    const row = viewport.querySelector<HTMLElement>(`[data-paper-id="${CSS.escape(id)}"]`)
    if (row) {
      focusPaperRef.current = undefined
      row.focus({ preventScroll: true })
    }
  }, [viewport])
  const handleRange = useCallback((start: number, last: number) => {
    ensureRange(start, last)
    focusRow()
  }, [ensureRange, focusRow])
  useImperativeHandle(listRef, () => ({
    scrollToPaper(index, align, focusId) {
      if (index < 0 || index >= total)
        return
      focusPaperRef.current = focusId
      if (isGrid)
        gridRef.current?.scrollToIndex(index, align)
      else
        virtualListRef.current?.scrollToRow({ index, align: 'smart', behavior: 'instant' })
      focusRow()
    },
  }), [focusRow, total, isGrid])
  useLayoutEffect(focusRow)
  /** 根字号使用值：行高估算与测量缓存都以它为基准 */
  const rootFontSize = usedRootFontSize()

  const rowHeight = useDynamicRowHeight({
    defaultRowHeight: Math.round(rootFontSize * CARD_HEIGHT_ESTIMATE_REM) + CARD_GAP,
    key: rootFontSize,
  })

  const pendingRef = useRef<number | null>(null)
  // 查询变化后相同下标可能指向另一篇论文，丢弃旧的跨页导航。
  useLayoutEffect(() => {
    pendingRef.current = null
    focusPaperRef.current = undefined
  }, [grid?.queryKey])
  const selectedIndex = selId
    ? grid?.paperIndexes.get(selId)
    : undefined
  useLayoutEffect(() => {
    if (!grid || !viewport)
      return
    const index = pendingRef.current
    if (index === null)
      return
    if (index >= total || grid.error) {
      pendingRef.current = null
      return
    }
    const paper = paperAt(index)
    if (paper) {
      pendingRef.current = null
      useUiStore.getState().setSelId(paper.id)
      focusPaperRef.current = paper.id
      focusRow()
    }
  }, [
    grid,
    viewport,
    total,
    paperAt,
    focusRow,
  ])

  const navigate = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (!grid || event.defaultPrevented || event.target instanceof HTMLInputElement)
      return
    const id = (event.target as HTMLElement).closest<HTMLElement>('[data-paper-id]')?.dataset.paperId
    const current = pendingRef.current ?? (id
      ? grid.paperIndexes.get(id)
      : selectedIndex)
    const columns = gridRef.current?.columns ?? 1
    const moves: Record<string, number> = {
      ArrowLeft: -1,
      ArrowRight: 1,
      ArrowUp: -columns,
      ArrowDown: columns,
    }
    const delta = moves[event.key]
    if (!delta && event.key !== 'Home' && event.key !== 'End')
      return
    event.preventDefault()
    event.stopPropagation()
    const index = event.key === 'End'
      ? total - 1
      : event.key === 'Home' || current === undefined
        ? 0
        : Math.min(total - 1, Math.max(0, current + delta))
    gridRef.current?.scrollToIndex(index, 'auto')
    const paper = paperAt(index)
    pendingRef.current = paper ? null : index
    if (!paper) {
      ensureRange(index, index)
      return
    }
    useUiStore.getState().setSelId(paper.id)
    focusPaperRef.current = paper.id
    focusRow()
  }

  const hasMenu = !!(groups.length || onRemoveFromGroup || onDeletePaper || onTogglePin || onCreateLatex || onCreateOverleaf)
  const hasContextMenu = hasMenu || !!onRefreshAttachments || !!onRevealPaperFolder

  const rowProps = useMemo<CardRowData>(
    () => ({
      isGrid,
      flipEnabled,
      paperAt,
      tasks: tasksByPaperId,
      onCancelAttachmentCopy,
      selId,
      onPaperClick,
      groups,
      onToggleGroup,
      onRemoveFromGroup,
      onDeletePaper,
      onTogglePin,
      onCreateLatex,
      onCreateOverleaf,
      onRefreshAttachments,
      onRevealPaperFolder,
      selectMode,
      isSelected,
      onToggleSelect,
      hasMenu,
      hasContextMenu,
    }),
    [
      isGrid,
      flipEnabled,
      paperAt,
      tasksByPaperId,
      onCancelAttachmentCopy,
      selId,
      onPaperClick,
      groups,
      onToggleGroup,
      onRemoveFromGroup,
      onDeletePaper,
      onTogglePin,
      onCreateLatex,
      onCreateOverleaf,
      onRefreshAttachments,
      onRevealPaperFolder,
      selectMode,
      isSelected,
      onToggleSelect,
      hasMenu,
      hasContextMenu,
    ],
  )

  return (
    <div
      className="absolute inset-0 flex flex-col"
      onKeyDown={isGrid ? navigate : undefined}
      onPointerDownCapture={() => {
        pendingRef.current = null
        focusPaperRef.current = undefined
      }}
    >
      <ScrollPane className="min-h-0 flex-1" viewportRef={handleViewport}>
        {viewport && (isGrid
          ? (
              <VirtualGrid
                key={grid?.queryKey}
                ref={gridRef}
                viewport={viewport}
                count={total}
                measure={measurePapers}
                preferredIndex={selectedIndex}
                onRange={handleRange}
              >
                {index => <CardRow {...rowProps} index={index} style={gridCellStyle} />}
              </VirtualGrid>
            )
          : (
              <div className={skin.container6}>
                <ListAny
                  listRef={virtualListRef}
                  scrollElement={viewport}
                  rowComponent={CardRow}
                  rowCount={total}
                  rowHeight={rowHeight}
                  rowProps={rowProps}
                  defaultHeight={600}
                  overscanCount={OVERSCAN}
                  onRowsRendered={(visible: RowRange) => handleRange(visible.startIndex, visible.stopIndex)}
                />
              </div>
            ))}
      </ScrollPane>
    </div>
  )
}
