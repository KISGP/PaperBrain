/**
 * @description 论文卡片列表：无边框三行条目（标题 / 作者 / 日期·来源），多选由工具栏「多选」按钮进入，
 * 下载状态显示在行右端。表格与卡片共用同一份排序/筛选结果，本组件只负责卡片态渲染与视图内交互；
 * 行按需挂载（react-window 动态行高 + 覆盖式滚动容器），长列表不再为每篇论文常驻卡片与菜单根。
 */

import type React from 'react'
import * as ContextMenu from '@radix-ui/react-context-menu'
import { Button } from '@renderer/components/ui/Button'
import Checkbox from '@renderer/components/ui/Checkbox'
import MathText from '@renderer/components/ui/MathText'
import ScrollPane from '@renderer/components/ui/ScrollPane'
import { PaperMenuItems } from '@renderer/features/papers/components/PaperListRow'
import { type PaperTableHandle } from '@renderer/features/papers/components/PaperTable'
import { cn } from '@renderer/lib/cn'
import { dateTextOf } from '@renderer/lib/paper'
import { usedRootFontSize } from '@renderer/lib/rootFontSize'
import { DOWNLOAD_KIND_NOUNS, type DownloadTask, tasksByPaper, useDownloads } from '@renderer/store/downloads'
import { MENU_PANEL_CLS } from '@renderer/styles/menu'
import { authorsSummary, authorsText } from '@shared/lib/paperOrder'
import { type Paper } from '@shared/types'
import { Pin, X } from 'lucide-react'
import { type ComponentType, type CSSProperties, type Ref, useCallback, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from 'react'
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

export interface PaperCardListProps {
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
  /** 删除论文（仅全库论文视图传入，点击后由调用方弹确认框） */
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
    <div className="flex flex-none flex-col items-end gap-1 pr-1">
      {tasks.map((task) => {
        const noun = DOWNLOAD_KIND_NOUNS[task.kind]
        if (task.status === 'error') {
          return (
            <span key={task.id} className="max-w-28 truncate text-xs text-danger-text" title={task.error}>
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
          <div key={task.id} className="flex items-center gap-1">
            <div className="flex w-20 flex-col items-end gap-1">
              <span className="text-xs text-accent tabular-nums">
                {task.status === 'queued'
                  ? '等待复制'
                  : task.status === 'cancelling'
                    ? '正在取消…'
                    : `${noun}中 · ${Math.round(pct)}%`}
              </span>
              {task.status === 'queued'
                ? null
                : (
                    <span className="h-0.75 w-full overflow-hidden rounded-full bg-chipbg">
                      <span
                        className="block h-full bg-accent/70"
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
                    className="size-5"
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

/**
 * @description 单张论文卡片行：把 List 注入的 style 应用到最外层节点以承接定位，行盒底部留卡片间距，
 * 行高由动态测量上报。
 */
function CardRow({
  index,
  style,
  ariaAttributes,
  paperAt,
  tasks,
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
  hasContextMenu,
}: CardRowProps): React.JSX.Element | null {
  const p = paperAt(index)
  // 未加载区段：渲染等高空骨架，保证滚动条与行位置稳定
  if (!p) {
    return (
      <div style={style} aria-hidden className="px-2.5 py-2">
        <div className="h-18 animate-pulse rounded-lg bg-chipbg/60" />
      </div>
    )
  }
  const paperTasks = tasks[p.id] ?? []
  const active = p.id === selId
  const body = (
    <div
      data-paper-id={p.id}
      role="button"
      tabIndex={0}
      onClick={() => onPaperClick(p.id)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          onPaperClick(p.id)
        }
      }}
      className={cn(
        'group relative flex cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-2 ',
        active ? 'bg-accent/10' : 'hover:bg-hover',
      )}
    >
      {selectMode && onToggleSelect
        ? (
            <Checkbox
              checked={isSelected?.(p.id) ?? false}
              onChange={() => onToggleSelect(p.id)}
              onClick={e => e.stopPropagation()}
              aria-label="选择论文"
            />
          )
        : null}
      <div className="min-w-0 flex-1">
        <div className="flex min-h-4.5 min-w-0 items-center gap-1.5 text-lg leading-snug font-medium text-text">
          <span className="min-w-0 flex-1 truncate">
            <MathText text={p.title} />
          </span>
          {p.pinned
            ? (
                <span
                  role="img"
                  aria-label="已置顶"
                  title="已置顶"
                  className="flex flex-none items-center text-accent"
                >
                  <Pin size={14} aria-hidden="true" />
                </span>
              )
            : null}
        </div>
        <div
          className="mt-0.5 min-h-4.5 truncate text-sm text-muted"
          title={authorsText(p)}
        >
          {authorsSummary(p.authors)}
        </div>
        <div className="mt-0.5 flex min-h-4.5 items-center gap-1.5 text-sm text-faint">
          <span className="tabular-nums">{dateTextOf(p)}</span>
          {p.venue
            ? (
                <>
                  <span className="text-[#cdd2d8]">·</span>
                  <span className="truncate text-muted">{p.venue}</span>
                </>
              )
            : null}
        </div>
      </div>
      {paperTasks.length
        ? <DownloadStatus tasks={paperTasks} onCancelAttachmentCopy={onCancelAttachmentCopy} />
        : null}
    </div>
  )
  return (
    <div style={style} className="pb-px" {...(ariaAttributes ?? {})}>
      {hasContextMenu
        ? (
            <ContextMenu.Root>
              <ContextMenu.Trigger asChild>{body}</ContextMenu.Trigger>
              <ContextMenu.Portal>
                <ContextMenu.Content className={MENU_PANEL_CLS}>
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
}

/**
 * @description 论文卡片列表：纯文字无边框条目，多选由工具栏按钮进入（进入后行内才渲染复选框），后台任务状态显示于行右端。
 * @remarks 行按需挂载（react-window 动态行高 + 覆盖式滚动容器）；选中态与多选集合由父级持有，离屏行不渲染。
 */
export default function PaperCardList({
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
  useImperativeHandle(listRef, () => ({
    scrollToPaper(index, _align, focusId) {
      if (!virtualListRef.current || index < 0 || index >= total)
        return
      focusPaperRef.current = focusId
      virtualListRef.current.scrollToRow({ index, align: 'smart', behavior: 'instant' })
      focusRow()
    },
  }), [focusRow, total])
  useLayoutEffect(focusRow)
  /** 根字号使用值：行高估算与测量缓存都以它为基准 */
  const rootFontSize = usedRootFontSize()

  const rowHeight = useDynamicRowHeight({
    defaultRowHeight: Math.round(rootFontSize * CARD_HEIGHT_ESTIMATE_REM) + CARD_GAP,
    key: rootFontSize,
  })

  const hasMenu = !!(groups.length || onRemoveFromGroup || onDeletePaper || onTogglePin || onCreateLatex || onCreateOverleaf)
  const hasContextMenu = hasMenu || !!onRefreshAttachments || !!onRevealPaperFolder

  const rowProps = useMemo<CardRowData>(
    () => ({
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
    <div className="absolute inset-0 flex flex-col">
      <ScrollPane className="min-h-0 flex-1" viewportRef={handleViewport}>
        {/* 内缩在 List 根节点之外：绝对定位行以 List 根的 padding 边为基准，padding 必须落在祖先上 */}
        <div className="p-2">
          {viewport
            ? (
                <ListAny
                  listRef={virtualListRef}
                  scrollElement={viewport}
                  rowComponent={CardRow}
                  rowCount={total}
                  rowHeight={rowHeight}
                  rowProps={rowProps}
                  defaultHeight={600}
                  overscanCount={OVERSCAN}
                  onRowsRendered={(visible: { startIndex: number, stopIndex: number }) => {
                    ensureRange(visible.startIndex, visible.stopIndex)
                    focusRow()
                  }}
                />
              )
            : null}
        </div>
      </ScrollPane>
    </div>
  )
}
