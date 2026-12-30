import * as ContextMenu from '@radix-ui/react-context-menu'
import { Button } from '@renderer/components/ui/Button'
import Checkbox from '@renderer/components/ui/Checkbox'
import MathText from '@renderer/components/ui/MathText'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@renderer/components/ui/Tooltip'
import { resolveAttachmentDragFromTransfer } from '@renderer/features/papers/components/attachmentDrag'
import { TagContentWidthContext } from '@renderer/features/papers/components/ListPane'
import { ReadingCurve, readingDuration } from '@renderer/features/papers/components/ReadingCurve'
import { addedDateTextOf, dateTextOf, lastReadTextOf, shortAuthors } from '@renderer/features/papers/lib/paper'
import {
  COLUMN_SHIFT_TRANSITION,
  type ColumnDef,
  columnShift,
  useListColumnsStore,
  visibleColumns,
} from '@renderer/features/papers/store/listColumns'
import { cn } from '@renderer/lib/cn'
import { usedRootFontSize } from '@renderer/lib/rootFontSize'
import { MENU_PANEL_CLS } from '@renderer/styles/menu'
import { type TextAttachmentKind } from '@shared/lib/attachmentKinds'
import { tagPathIn } from '@shared/lib/paperOrder'
import { effectiveTagColor, tagChipFace } from '@shared/lib/tagColor'
import { type AttachmentRevealTarget, type Paper, type Tag } from '@shared/types'
import { Pin } from 'lucide-react'
import React, { useMemo, useState } from 'react'
import toast from 'react-hot-toast'
import { DownloadRow, FileRow, FolderRow, StateRow } from './AttachmentRows'
import { PaperMenuItems } from './PaperMenuItems'
import { type RowItem } from './PaperTableModel'
import { TitleTranslationCell } from './TitleTranslationCell'

/* grid 列模板由列配置 store 派生（style 注入），类名只保留列无关部分 */
const ROW_BASE
  = 'group/row relative grid items-stretch pl-pane-label pr-3 border-b border-hairline cursor-pointer text-sm text-text'

function progressColor(pr?: number | null): string {
  const t = Math.min(1, Math.max(0, pr ?? 0))
  const mix = (a: number, b: number) => Math.round(a + (b - a) * t)
  // 0% = 浅蓝紫 #c9d3ea  →  100% = 绿 #2fce4e
  return `rgb(${mix(0xC9, 0x2F)}, ${mix(0xD3, 0xCE)}, ${mix(0xEA, 0x4E)})`
}

/**
 * @description 缺省标签索引（未注入时的空映射，避免每次渲染新建）。
 */
const EMPTY_TAG_INDEX = new Map<string, Tag>()

/* ---------- 标签列铺满布局：canvas 测宽 + 贪心放置 ----------
   常量与标签 chip / 单元格的 Tailwind 类一一对应：text-xs=0.6875rem（应用自定义档）、
   px-1.5=左右各 0.375rem、gap-1=0.25rem。 */
const TAG_CHIP_FONT_REM = 0.6875
const TAG_CHIP_PAD_REM = 0.75
const TAG_GAP_REM = 0.25

const chipTextWidthCache = new Map<string, number>()
let chipMeasureCtx: CanvasRenderingContext2D | null = null

// canvas 侧无法感知 webfont 异步加载完成，加载完成事件后清缓存让后续渲染按新字体度量重算
if (typeof document !== 'undefined')
  document.fonts.addEventListener('loadingdone', () => chipTextWidthCache.clear())

// 字体串随根字号使用值（系统文字缩放）与 body 字体（UI 字体设置）变化，入缓存键后无需订阅失效
function chipFontSpec(): string {
  return `${TAG_CHIP_FONT_REM * usedRootFontSize()}px ${getComputedStyle(document.body).fontFamily}`
}

// canvas 测量单行文本宽度（px）；canvas 不可用时按字数粗估（偏保守，chip 少放不溢出）
function chipTextWidth(text: string, font: string): number {
  const key = `${font}\u0000${text}`
  const cached = chipTextWidthCache.get(key)
  if (cached !== undefined)
    return cached
  const ctx = chipMeasureCtx ?? document.createElement('canvas').getContext('2d')
  chipMeasureCtx = ctx
  let w: number
  if (ctx) {
    ctx.font = font
    w = ctx.measureText(text).width
  }
  else {
    w = text.length * TAG_CHIP_FONT_REM * usedRootFontSize()
  }
  chipTextWidthCache.set(key, w)
  return w
}

// 贪心铺满：返回可用宽度内能完整放置的 chip 数（0 = 连第一颗都放不下，调用方强制截断显示第一颗）
function fitChipCount(
  widths: number[],
  avail: number,
  gap: number,
  counterWidthOf: (rest: number) => number,
): number {
  let acc = 0
  let shown = 0
  for (let i = 0; i < widths.length; i++) {
    const end = acc + (shown > 0
      ? gap
      : 0) + widths[i]
    const rest = widths.length - i - 1
    const need = rest > 0
      ? end + gap + counterWidthOf(rest)
      : end
    if (need > avail)
      break
    acc = end
    shown = i + 1
  }
  return shown
}

/**
 * @description paper 行的单元格内容：按列 id 分发；题名/作者/年份为原有列，期刊与标签为可选列。
 */
function Cell({
  col,
  p,
  tagIndex,
  cellStyle,
  sep,
  onTogglePin,
}: {
  col: ColumnDef
  p: Paper
  tagIndex: Map<string, Tag>
  /** 拖拽位移样式（表头拖拽期间由行组件按列槽位计算传入） */
  cellStyle?: React.CSSProperties
  /** 是否为非首列：非首列加左分隔线与左内边距 */
  sep?: boolean
  onRemoveFromGroup?: (p: Paper) => void
  onTogglePin?: (p: Paper) => void
}) {
  const sepCls = sep ? ' border-l border-hairline pl-3' : ''
  switch (col.id) {
    case 'title':
      return (
        <div
          className={cn('flex min-w-0 items-center pr-3', sepCls)}
          style={cellStyle}
        >
          <span
            className="block min-w-0 flex-1 truncate font-medium"
            title={p.title}
          >
            <MathText text={p.title} />
          </span>
          {p.pinned
            ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  aria-label="取消置顶"
                  title="取消置顶"
                  className="text-accent"
                  onClick={(e) => {
                    e.stopPropagation()
                    onTogglePin?.(p)
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ')
                      e.stopPropagation()
                  }}
                >
                  <Pin aria-hidden="true" />
                </Button>
              )
            : null}
        </div>
      )
    case 'titleTranslation':
      return (
        <div className={cn('flex min-w-0 items-center pr-3', sepCls)} style={cellStyle}>
          <TitleTranslationCell key={p.id} paper={p} />
        </div>
      )
    case 'authors':
      return (
        <div
          className={cn(
            'flex min-w-0 items-center pr-3 text-sm text-muted',
            sepCls,
          )}
          style={cellStyle}
          title={shortAuthors(p)}
        >
          <span className="min-w-0 truncate">{shortAuthors(p)}</span>
        </div>
      )
    case 'year':
      return (
        <div
          className={cn(
            'flex items-center gap-1 pr-3 text-faint tabular-nums',
            sepCls,
          )}
          style={cellStyle}
        >
          <span className="min-w-0 truncate">{dateTextOf(p)}</span>
        </div>
      )
    case 'addedAt':
      return (
        <div
          className={cn(
            'flex min-w-0 items-center pr-3 text-faint tabular-nums',
            sepCls,
          )}
          style={cellStyle}
        >
          <span className="min-w-0 truncate">{addedDateTextOf(p)}</span>
        </div>
      )
    case 'lastReadAt': {
      const text = lastReadTextOf(p)
      return (
        <div
          className={cn(
            'flex min-w-0 items-center pr-3 text-faint tabular-nums',
            sepCls,
          )}
          style={cellStyle}
          title={text || undefined}
        >
          <span className="min-w-0 truncate">{text}</span>
        </div>
      )
    }
    case 'readingSeconds':
      return (
        <div
          className={cn('flex min-w-0 items-center pr-3 text-muted tabular-nums', sepCls)}
          style={cellStyle}
          title={p.readingSeconds
            ? readingDuration(p.readingSeconds, true)
            : undefined}
        >
          <span className="truncate">
            {p.readingSeconds
              ? readingDuration(p.readingSeconds)
              : ''}
          </span>
        </div>
      )
    case 'readingDays':
      return (
        <div className={cn('flex min-w-0 items-center pr-3', sepCls)} style={cellStyle}>
          {p.readingDays && <ReadingCurve key={p.id} days={p.readingDays} />}
        </div>
      )
    case 'venue':
      return (
        <div
          className={cn(
            'flex min-w-0 items-center pr-3 text-sm text-muted',
            sepCls,
          )}
          style={cellStyle}
          title={p.venue || undefined}
        >
          <span className="min-w-0 truncate">{p.venue}</span>
        </div>
      )
    case 'tags':
      return <TagCell p={p} tagIndex={tagIndex} sepCls={sepCls} cellStyle={cellStyle} />
    default:
      return null
  }
}

function TagCell({ p, tagIndex, sepCls, cellStyle }: {
  p: Paper
  tagIndex: Map<string, Tag>
  sepCls: string
  cellStyle?: React.CSSProperties
}) {
  const avail = React.use(TagContentWidthContext)
  const chips = (p.tagIds ?? [])
    .map(id => tagIndex.get(id))
    .filter((t): t is Tag => !!t)
    .map(t => ({
      id: t.id,
      path: tagPathIn(tagIndex, t.id),
      color: effectiveTagColor(t, tagIndex),
    }))
    .filter(c => c.path !== '')
  // 按本列轨道宽贪心铺满 chip（整颗放下才放），放不下的进「+N」；
  // 连第一颗都放不下时强制截断显示第一颗，保证格子不空
  const rem = usedRootFontSize()
  const font = chipFontSpec()
  const shown = fitChipCount(
    chips.map(c => chipTextWidth(c.path, font) + TAG_CHIP_PAD_REM * rem),
    avail,
    TAG_GAP_REM * rem,
    rest => chipTextWidth(`+${rest}`, font),
  )
  const faceChips = chips.slice(0, shown > 0
    ? shown
    : 1)
  const rest = chips.length - faceChips.length
  return (
    <div
      className={cn(
        'flex min-w-0 items-center gap-1 overflow-hidden pr-3',
        sepCls,
      )}
      style={cellStyle}
    >
      {faceChips.map(c => (
        <span
          key={c.id}
          className="max-w-full truncate rounded-full px-1.5 py-px text-xs leading-[1.6]"
          style={tagChipFace(c.color)}
        >
          {c.path}
        </span>
      ))}
      {rest > 0
        ? (
            <TooltipProvider delayDuration={250}>
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    className="h-auto min-h-0 p-0 text-xs leading-[1.6] text-faint hover:bg-transparent hover:text-text"
                    aria-label={`查看全部 ${chips.length} 个标签`}
                    onClick={e => e.stopPropagation()}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ')
                        e.stopPropagation()
                    }}
                  >
                    +
                    {rest}
                  </Button>
                </TooltipTrigger>
                <TooltipContent
                  side="bottom"
                  align="end"
                  sideOffset={6}
                  className="w-[min(32rem,calc(100vw-2rem))] max-w-[calc(100vw-2rem)] rounded-lg p-3 text-text"
                  style={{ boxShadow: 'var(--shadow-pb-float), 0 10px 24px rgba(15, 15, 15, 0.16)' }}
                >
                  <div className="flex max-h-[min(60vh,28rem)] flex-wrap gap-1.5 overflow-y-auto overscroll-contain">
                    {chips.map(c => (
                      <span
                        key={c.id}
                        className="max-w-full rounded-full px-2 py-1 text-xs leading-snug wrap-break-word whitespace-normal"
                        style={tagChipFace(c.color)}
                      >
                        {c.path}
                      </span>
                    ))}
                  </div>
                </TooltipContent>
              </Tooltip>
            </TooltipProvider>
          )
        : null}
    </div>
  )
}

/**
 * @description 论文表格行内容需要的业务数据、动作和布局样式。
 */
export interface RowProps {
  style: React.CSSProperties
  ariaAttributes?: React.AriaAttributes
  row: RowItem
  exiting?: boolean
  selId: string | null
  onPaperClick: (id: string) => void
  onFileClick: (id: string, name: string) => void
  // 创建文本附件并在阅读窗打开。
  onCreateTextAttachment?: (id: string, kind: TextAttachmentKind) => void
  /** 右键「新建 LaTeX 项目」：创建默认项目并打开阅读窗工作区。 */
  onCreateLatex?: (id: string) => void
  onCreateOverleaf?: (id: string) => void
  /** 附件右键「翻译为中文」（仅 PDF 条目出现）：打开页码范围输入，译文 PDF 挂同一论文（同名覆盖） */
  onTranslateFile?: (
    paperId: string,
    attachmentId: string,
    fileName: string,
  ) => void
  /** 附件右键「生成检测标注 PDF」（仅 PDF 条目出现）：按当前版面模型画类别色框出副本附件 */
  onGenerateLayoutFile?: (paperId: string, attachmentId: string) => void
  /** 附件右键「转成 Markdown」：等待文本、公式和图表提取并登记 Markdown 附件 */
  onExportMarkdown?: (
    paperId: string,
    attachmentId: string,
    fileName: string,
  ) => void
  onRetryDownload: (p: Paper) => void
  /** 取消该论文进行中的下载（下载行 × 按钮） */
  onCancelDownload: (id: string) => void
  /** 取消指定附件复制批次。 */
  onCancelAttachmentCopy: (batchId: string) => void
  dropTargetId: string | null
  editing: { ownerId: string, name: string } | null
  onRenameStart: (ownerId: string, name: string) => void
  onRenameCommit: (ownerId: string, oldName: string, newName: string) => void
  onRenameCancel: () => void
  onDeleteFile: (ownerId: string, name: string) => void
  /** 附件右键「使用默认应用打开」：交给系统默认程序打开该附件（缺省 = 菜单不出该项） */
  onOpenExternal?: (ownerId: string, name: string) => void
  /** 在资源管理器中定位附件文件或打开附件目录。 */
  onRevealAttachment: (ownerId: string, name: string, target?: AttachmentRevealTarget) => void
  /** 附件右键「设为主文件」：把该附件设为论文主文件（缺省 = 菜单不出该项） */
  onSetMainFile?: (paperId: string, attachmentId: string) => void
  overleafBound?: boolean
  onToggleAttachmentFolder: (paperId: string, path: string) => void
  onRenameAttachmentFolder: (paperId: string, path: string, newName: string) => Promise<boolean>
  onDeleteAttachmentFolder?: (paperId: string, path: string) => void
  /** 分组字典（右键「加入分组…」子菜单条目来源） */
  groups?: Array<{ id: string, name: string }>
  /** 子菜单勾/取消一个分组：joined=true 表示当前已属该组、本次提交移出（缺省 = 不提供子菜单） */
  onToggleGroup?: (p: Paper, groupId: string, joined: boolean) => void
  /** 把论文移出当前分组（仅分组视图传入；传入时年份列出现移出按钮与右键项） */
  onRemoveFromGroup?: (p: Paper) => void
  /** 菜单「删除论文」：点击后进删除确认（缺省 = 菜单不出该项） */
  onDeletePaper?: (p: Paper) => void
  /** 切换论文置顶状态。 */
  onTogglePin?: (p: Paper) => void
  // 论文行右键菜单刷新附件目录。
  onRefreshAttachments?: (id: string) => void | Promise<void>
  // 在资源管理器中打开论文附件根目录。
  onRevealPaperFolder?: (id: string) => void
  // 移动文件行到目标论文的附件文件夹。
  onMoveAttachment: (
    sourcePaperId: string,
    fileName: string,
    targetPaperId: string,
    folderPath: string,
  ) => void
  /** 行选中判定（多选模式传入；行首渲染常驻复选框） */
  isSelected?: (id: string) => boolean
  /** 切换某论文的多选勾选 */
  onToggleSelect?: (id: string) => void
  /** 标签索引（标签列路径取值用；缺省按空索引处理） */
  tagIndex?: Map<string, Tag>
}

/**
 * @description 行定位动画由外层容器处理，行内容仅在业务数据或列布局变化时更新。
 */
export const PaperRowContent = React.memo((props: RowProps) => {
  const {
    style,
    ariaAttributes,
    row,
    exiting,
    selId,
    onPaperClick,
    onFileClick,
    onCreateTextAttachment,
    onCreateLatex,
    onCreateOverleaf,
    onTranslateFile,
    onGenerateLayoutFile,
    onExportMarkdown,
    onRetryDownload,
    onCancelDownload,
    onCancelAttachmentCopy,
    dropTargetId,
    editing,
    onRenameStart,
    onRenameCommit,
    onRenameCancel,
    onDeleteFile,
    onOpenExternal,
    onRevealAttachment,
    onSetMainFile,
    onToggleAttachmentFolder,
    onRenameAttachmentFolder,
    onDeleteAttachmentFolder,
    groups,
    onToggleGroup,
    onRemoveFromGroup,
    onDeletePaper,
    onTogglePin,
    onRefreshAttachments,
    onRevealPaperFolder,
    onMoveAttachment,
    isSelected,
    onToggleSelect,
  } = props
  const { tagIndex = EMPTY_TAG_INDEX } = props
  const [dragOverRoot, setDragOverRoot] = useState(false)

  /* 列序/显隐/宽度/拖拽全局配置：行 grid 模板与单元格集合都由它派生 */
  const order = useListColumnsStore(s => s.order)
  const hidden = useListColumnsStore(s => s.hidden)
  const drag = useListColumnsStore(s => s.drag)
  const settle = useListColumnsStore(s => s.settle)
  const visible = useMemo(() => visibleColumns(order, hidden), [order, hidden])
  // 未加载区段：等高空骨架（行高与论文行一致，滚动条位置稳定）
  if (row.type === 'skeleton') {
    return (
      <div style={style} aria-hidden className="px-2 py-1.5">
        <div className="h-7 animate-pulse rounded bg-chipbg/60" />
      </div>
    )
  }

  if (row.type === 'paper') {
    const p = row.p
    const open = row.open
    const hasMoreMenu = !!(
      onToggleGroup
      || onRemoveFromGroup
      || onCreateTextAttachment
      || onCreateLatex
      || onCreateOverleaf
      || onDeletePaper
      || onTogglePin
    )
    const hasContextMenu = hasMoreMenu || !!onRefreshAttachments || !!onRevealPaperFolder
    const body = (
      <div
        {...(ariaAttributes || {})}
        style={{
          ...style,
          gridTemplateColumns: 'var(--paper-columns)',
        }}
        className={cn(
          ROW_BASE,
          p.id === selId
            ? 'bg-accent/10 hover:bg-accent/10'
            : 'hover:bg-hover',
          p.id === dropTargetId || dragOverRoot
            ? ' ring-1 ring-accent ring-inset'
            : '',
        )}
        data-paper-id={p.id}
        role="button"
        tabIndex={0}
        aria-expanded={open}
        onDragOver={(e) => {
          if (!Array.from(e.dataTransfer.types).includes('Files'))
            return
          e.preventDefault()
          e.dataTransfer.dropEffect = 'move'
          setDragOverRoot(true)
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null))
            setDragOverRoot(false)
        }}
        onDrop={(e) => {
          const transfer = e.dataTransfer
          if (!Array.from(transfer.types).includes('Files'))
            return
          e.preventDefault()
          e.stopPropagation()
          setDragOverRoot(false)
          void resolveAttachmentDragFromTransfer(transfer)
            .then((source) => {
              if (source)
                onMoveAttachment(source.paperId, source.fileName, p.id, '')
            })
            .catch(error => toast.error(String((error as Error)?.message || error)))
        }}
        onClick={() => onPaperClick(p.id)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault()
            onPaperClick(p.id)
          }
        }}
      >
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-y-0 left-0 w-0.75"
          style={{
            backgroundColor: progressColor(p.progress),
          }}
        />
        {onToggleSelect
          ? (
              <Checkbox
                checked={isSelected?.(p.id) ?? false}
                onChange={() => onToggleSelect(p.id)}
                onClick={e => e.stopPropagation()}
                aria-label="选择论文"
                className="absolute top-1/2 left-1.5 z-10 -translate-y-1/2"
              />
            )
          : null}
        {visible.map((col, slot) => {
          const shift = drag
            ? columnShift(drag, slot)
            : 0
          const dragged = drag?.id === col.id
          const settleInfo = settle?.id === col.id
            ? settle
            : null
          const cellStyle: React.CSSProperties | undefined
            = drag || settleInfo
              ? {
                  transform:
                    !drag && settleInfo
                      ? `translate3d(${settleInfo.glide ? 0 : settleInfo.offset}px,0,0)`
                      : shift
                        ? `translate3d(${shift}px,0,0)`
                        : undefined,
                  /* 被拖列跟手无过渡；让位列拖拽中滑移；收尾列在 glide 帧起过渡归零。
                     落位提交时其余列的 transition 必须随 transform 同帧清除，
                     否则 transform 归零被动画化，叠加静态列位变化形成窜动闪烁 */
                  transition:
                    drag && !dragged
                      ? COLUMN_SHIFT_TRANSITION
                      : !drag && settleInfo?.glide
                          ? COLUMN_SHIFT_TRANSITION
                          : undefined,
                  ...(dragged || settleInfo
                    ? {
                        position: 'relative',
                        zIndex: 10,
                        backgroundColor: 'var(--color-panel)',
                      }
                    : {}),
                }
              : undefined
          return (
            <Cell
              key={col.id}
              col={col}
              p={p}
              tagIndex={tagIndex}
              cellStyle={cellStyle}
              sep={slot > 0}
              onRemoveFromGroup={onRemoveFromGroup}
              onTogglePin={onTogglePin}
            />
          )
        })}
      </div>
    )
    if (!hasContextMenu)
      return body
    return (
      <ContextMenu.Root>
        <ContextMenu.Trigger asChild>{body}</ContextMenu.Trigger>
        <ContextMenu.Portal>
          <ContextMenu.Content className={MENU_PANEL_CLS}>
            <PaperMenuItems
              M={ContextMenu}
              p={p}
              groups={groups}
              onCreateTextAttachment={onCreateTextAttachment}
              onCreateLatex={onCreateLatex}
              onCreateOverleaf={onCreateOverleaf}
              onToggleGroup={onToggleGroup}
              onRemoveFromGroup={onRemoveFromGroup}
              onDeletePaper={onDeletePaper}
              onTogglePin={onTogglePin}
              onRefreshAttachments={onRefreshAttachments}
              onRevealPaperFolder={onRevealPaperFolder}
            />
          </ContextMenu.Content>
        </ContextMenu.Portal>
      </ContextMenu.Root>
    )
  }

  if (row.type === 'state' || row.type === 'empty') {
    return <StateRow row={row} style={style} />
  }
  if (row.type === 'download') {
    return (
      <DownloadRow
        row={row}
        style={style}
        onRetryDownload={onRetryDownload}
        onCancelDownload={onCancelDownload}
        onCancelAttachmentCopy={onCancelAttachmentCopy}
      />
    )
  }
  if (row.type === 'folder') {
    return (
      <FolderRow
        row={row}
        style={style}
        exiting={exiting}
        overleafBound={props.overleafBound}
        onToggle={onToggleAttachmentFolder}
        onRename={onRenameAttachmentFolder}
        onDelete={onDeleteAttachmentFolder}
        onRevealAttachment={onRevealAttachment}
        onMoveAttachment={onMoveAttachment}
      />
    )
  }
  return (
    <FileRow
      row={row as Extract<RowItem, { type: 'file' }>}
      style={style}
      exiting={exiting}
      editing={editing}
      onFileClick={onFileClick}
      onTranslateFile={onTranslateFile}
      onGenerateLayoutFile={onGenerateLayoutFile}
      onExportMarkdown={onExportMarkdown}
      onRenameStart={onRenameStart}
      onRenameCommit={onRenameCommit}
      onRenameCancel={onRenameCancel}
      onDeleteFile={onDeleteFile}
      onOpenExternal={onOpenExternal}
      onRevealAttachment={onRevealAttachment}
      onSetMainFile={onSetMainFile}
      onMoveAttachment={onMoveAttachment}
    />
  )
})

export function Row({ index, rowAt, ...props }: Omit<RowProps, 'row'> & {
  index: number
  rowAt: (index: number) => RowItem
}) {
  return <PaperRowContent {...props} row={rowAt(index)} />
}
