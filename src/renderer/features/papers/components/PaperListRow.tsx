/**
 * @description 论文列表行：行模型类型 + 虚拟列表行组件（paper/state/download/folder/file + 右键菜单）。
 */

import * as ContextMenu from '@radix-ui/react-context-menu'
import { Button } from '@renderer/components/ui/Button'
import Checkbox from '@renderer/components/ui/Checkbox'
import FileIcon from '@renderer/components/ui/FileIcon'
import { Input } from '@renderer/components/ui/Input'
import MathText from '@renderer/components/ui/MathText'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@renderer/components/ui/Tooltip'
import AttachmentCloudDocsMenu from '@renderer/features/papers/components/AttachmentCloudDocsMenu'
import {
  resolveAttachmentDragFromTransfer,
  setAttachmentDrag,
} from '@renderer/features/papers/components/attachmentDrag'
import { useTrackSpace } from '@renderer/features/papers/components/ListPane'
import { COLUMN_SHIFT_TRANSITION, type ColumnDef, columnShift, FALLBACK_MIN_WIDTH, fitWidths, gridTemplate, useListColumnsStore, visibleColumns } from '@renderer/features/papers/store/listColumns'
import { cn } from '@renderer/lib/cn'
import { fmtBytes } from '@renderer/lib/format'
import { addedDateTextOf, dateTextOf, lastReadTextOf, shortAuthors } from '@renderer/lib/paper'
import { usedRootFontSize } from '@renderer/lib/rootFontSize'
import { DOWNLOAD_KIND_NOUNS, type DownloadTask } from '@renderer/store/downloads'
import { MENU_PANEL_CLS, MENU_SEPARATOR_CLS, menuItemCls } from '@renderer/styles/menu'
import { isNoteAttachment } from '@shared/lib/attachmentKinds'
import { tagPathIn } from '@shared/lib/paperOrder'
import { effectiveTagColor, tagChipFace } from '@shared/lib/tagColor'
import { type AttachmentRevealTarget, type Paper, type Tag } from '@shared/types'
import {
  Check,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  FilePlus,
  FilePlus2,
  FileText,
  Folder,
  FolderMinus,
  FolderOpen,
  FolderPlus,
  Languages,
  Pencil,
  PencilRuler,
  Pin,
  RefreshCw,
  ScanSearch,
  Star,
  Trash2,
  Workflow,
  X,
} from 'lucide-react'
import React, { useMemo, useState } from 'react'
import toast from 'react-hot-toast'

export const ROW_HEIGHT = 40

/* grid 列模板由列配置 store 派生（style 注入），类名只保留列无关部分 */
const ROW_BASE
  = 'group/row relative grid items-stretch pl-pane-label pr-3 border-b border-hairline cursor-pointer text-sm text-text hover:bg-hover'

function fmtSize(n: number | null | undefined): string {
  return fmtBytes(n)
}

function progressColor(pr?: number | null): string {
  const t = Math.min(1, Math.max(0, pr ?? 0))
  const mix = (a: number, b: number) => Math.round(a + (b - a) * t)
  // 0% = 浅蓝紫 #c9d3ea  →  100% = 绿 #2fce4e
  return `rgb(${mix(0xC9, 0x2F)}, ${mix(0xD3, 0xCE)}, ${mix(0xEA, 0x4E)})`
}

export interface AttachEntry {
  status: 'loading' | 'ok' | 'err'
  files: Array<{
    id: string
    ext: string
    fileName: string
    size?: number
    isMain?: boolean
  }>
  directories: string[]
  folder: string
  error?: string
}

/**
 * @description 缺省标签索引（未注入时的空映射，避免每次渲染新建）。
 */
const EMPTY_TAG_INDEX = new Map<string, Tag>()

/* ---------- 标签列铺满布局：canvas 测宽 + 贪心放置 ----------
   常量与标签 chip / 单元格的 Tailwind 类一一对应：text-xs=0.6875rem（应用自定义档）、
   px-1.5=左右各 0.375rem、gap-1=0.25rem、单元格 pr-3 与 sep 时的 pl-3 各 0.75rem。 */
const TAG_CHIP_FONT_REM = 0.6875
const TAG_CHIP_PAD_REM = 0.75
const TAG_GAP_REM = 0.25
const TAG_CELL_PAD_REM = 0.75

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
 * @description 论文表格行的内容类型。
 */
export type RowItem
  = | { type: 'paper', p: Paper, open: boolean }
    | { type: 'skeleton' }
    | {
      type: 'state' | 'empty'
      ownerId: string
      text: string
      title?: string
    }
    | {
      type: 'file'
      ownerId: string
      depth: number
      file: {
        id: string
        ext: string
        fileName: string
        size?: number
        isMain?: boolean
      }
    }
    | {
      type: 'folder'
      ownerId: string
      name: string
      path: string
      depth: number
      collapsed: boolean
    }
    | {
      type: 'download'
      p: Paper
      ownerId: string
      task: DownloadTask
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
  colWidth,
  onTogglePin,
}: {
  col: ColumnDef
  p: Paper
  tagIndex: Map<string, Tag>
  /** 拖拽位移样式（表头拖拽期间由行组件按列槽位计算传入） */
  cellStyle?: React.CSSProperties
  /** 是否为非首列：非首列加左分隔线与左内边距 */
  sep?: boolean
  /** 本列实际轨道宽 px（固定列由 fitWidths/调宽快照给出；弹性列为 undefined） */
  colWidth?: number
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
    case 'tags': {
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
      const cellPad = TAG_CELL_PAD_REM * rem
      const avail = (colWidth ?? col.width ?? col.minWidth ?? FALLBACK_MIN_WIDTH) - cellPad - (sep
        ? cellPad + 1
        : 0)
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
    default:
      return null
  }
}

/**
 * @description ContextMenu 与 DropdownMenu 共有的菜单原语集合（两者同名同签名，可互换渲染同一份条目）。
 */
export type MenuPrimitives = Pick<
  typeof ContextMenu,
  | 'Item'
  | 'Separator'
  | 'Sub'
  | 'SubTrigger'
  | 'Portal'
  | 'SubContent'
  | 'CheckboxItem'
  | 'ItemIndicator'
>

const MENU_ITEM_CLS = menuItemCls(false)

/**
 * @description 行操作菜单条目：右键菜单与 hover「⋯」下拉共用，避免两处条目漂移。
 */
export function PaperMenuItems({
  M,
  p,
  groups,
  onCreateNote,
  onCreateCanvas,
  onCreateWhiteboard,
  onCreateLatex,
  onCreateOverleaf,
  onToggleGroup,
  onRemoveFromGroup,
  onDeletePaper,
  onRefreshAttachments,
  onTogglePin,
}: {
  M: MenuPrimitives
  // 目标论文。
  p: Paper
  groups?: Array<{ id: string, name: string }>
  onCreateNote?: (id: string) => void
  onCreateCanvas?: (id: string) => void
  onCreateWhiteboard?: (id: string) => void
  onCreateLatex?: (id: string) => void
  onCreateOverleaf?: (id: string) => void
  onToggleGroup?: (p: Paper, groupId: string, joined: boolean) => void
  onRemoveFromGroup?: (p: Paper) => void
  onDeletePaper?: (p: Paper) => void
  onRefreshAttachments?: (id: string) => void | Promise<void>
  onTogglePin?: (p: Paper) => void
}) {
  const {
    Item,
    Separator,
    Sub,
    SubTrigger,
    Portal,
    SubContent,
    CheckboxItem,
    ItemIndicator,
  } = M
  return (
    <>
      {onRefreshAttachments
        ? (
            <Item className={MENU_ITEM_CLS} onSelect={() => void onRefreshAttachments(p.id)}>
              <RefreshCw size={13} className="text-muted" />
              刷新附件
            </Item>
          )
        : null}
      {onTogglePin
        ? (
            <Item className={MENU_ITEM_CLS} onSelect={() => onTogglePin(p)}>
              <Pin size={13} className={p.pinned ? 'text-accent' : 'text-muted'} />
              {p.pinned ? '取消置顶' : '置顶'}
            </Item>
          )
        : null}
      {onCreateNote
        ? (
            <Item className={MENU_ITEM_CLS} onSelect={() => onCreateNote(p.id)}>
              <FilePlus size={13} className="text-muted" />
              新建笔记
            </Item>
          )
        : null}
      {onCreateCanvas
        ? (
            <Item className={MENU_ITEM_CLS} onSelect={() => onCreateCanvas(p.id)}>
              <PencilRuler size={13} className="text-muted" />
              新建画布
            </Item>
          )
        : null}
      {onCreateWhiteboard
        ? (
            <Item className={MENU_ITEM_CLS} onSelect={() => onCreateWhiteboard(p.id)}>
              <Workflow size={13} className="text-muted" />
              新建白板
            </Item>
          )
        : null}
      {onCreateLatex
        ? (
            <Item className={MENU_ITEM_CLS} onSelect={() => onCreateLatex(p.id)}>
              <FilePlus2 size={13} className="text-muted" />
              新建 LaTeX 项目
            </Item>
          )
        : null}
      {onCreateOverleaf
        ? (
            <Item className={MENU_ITEM_CLS} onSelect={() => onCreateOverleaf(p.id)}>
              <img src="./assets/overleaf.svg" alt="" className="size-3.5 shrink-0" />
              新建 Overleaf 项目
            </Item>
          )
        : null}
      {onToggleGroup
        ? (
            <Sub>
              <SubTrigger
                className={cn(MENU_ITEM_CLS, 'data-[state=open]:bg-hover')}
              >
                <FolderPlus size={13} className="text-muted" />
                加入分组…
                <ChevronRight size={12} className="ml-auto text-faint" />
              </SubTrigger>
              <Portal>
                <SubContent className={MENU_PANEL_CLS} sideOffset={4}>
                  {(groups ?? []).length === 0
                    ? (
                        <Item
                          disabled
                          className="flex items-center gap-2 rounded px-2 py-1.5 outline-none select-none"
                        >
                          暂无分组
                        </Item>
                      )
                    : (
                        (groups ?? []).map((g) => {
                          const joined = (p.groupIds ?? []).includes(g.id)
                          return (
                            <CheckboxItem
                              key={g.id}
                              checked={joined}
                              onCheckedChange={() => onToggleGroup(p, g.id, joined)}
                              className={MENU_ITEM_CLS}
                            >
                              <span className="flex w-3 flex-none items-center justify-center">
                                <ItemIndicator>
                                  <Check size={12} className="text-accent" />
                                </ItemIndicator>
                              </span>
                              <span className="min-w-0 truncate">{g.name}</span>
                            </CheckboxItem>
                          )
                        })
                      )}
                </SubContent>
              </Portal>
            </Sub>
          )
        : null}
      {onRemoveFromGroup
        ? (
            <Item className={MENU_ITEM_CLS} onSelect={() => onRemoveFromGroup(p)}>
              <FolderMinus size={13} className="text-muted" />
              移出分组
            </Item>
          )
        : null}
      {onDeletePaper
        ? (
            <>
              <Separator className={MENU_SEPARATOR_CLS} />
              <Item
                className={cn(
                  MENU_ITEM_CLS,
                  ' text-danger-text data-highlighted:bg-danger-soft',
                )}
                onSelect={() => onDeletePaper(p)}
              >
                <Trash2 size={13} />
                删除论文
              </Item>
            </>
          )
        : null}
    </>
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
  /** 右键「新建笔记」：创建 md 附件并进阅读窗编辑（缺省 = 菜单不出该项） */
  onCreateNote?: (id: string) => void
  /** 右键「新建画布」：创建 excalidraw 附件并进阅读窗编辑（缺省 = 菜单不出该项） */
  onCreateCanvas?: (id: string) => void
  // 创建白板附件并在阅读窗打开。
  onCreateWhiteboard?: (id: string) => void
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

/* ---------- 附件行（state/empty/download/folder/file）：外层为虚拟列表槽位（行高按动画进度给出，裁切揭示），
   内层固定 40px 排版。内层高度必须取 ROW_HEIGHT（px 常量）而非 h-10：系统文本缩放会放大根字号，
   rem 高度随之超过槽位，内容居中位置整体下沉且越界部分被下一行遮盖 ---------- */

/** state/empty 附件行（纯文字提示）。 */
function StateRow({ row, style }: {
  row: Extract<RowItem, { type: 'state' | 'empty' }>
  style: React.CSSProperties
}) {
  return (
    <div
      style={style}
      data-paper-id={row.ownerId}
      className="overflow-hidden border-b border-hairline bg-panel-soft"
      title={row.title || ''}
    >
      <div
        style={{ height: ROW_HEIGHT }}
        className="flex items-center truncate pr-3 pl-pane-attach text-sm text-muted"
      >
        {row.text}
      </div>
    </div>
  )
}

/**
 * @description 附件目录行：显示目录层级并切换其子文件的可见状态。
 */
function FolderRow({
  row,
  style,
  exiting,
  overleafBound,
  onToggle,
  onRename,
  onDelete,
  onRevealAttachment,
  onMoveAttachment,
}: {
  row: Extract<RowItem, { type: 'folder' }>
  style: React.CSSProperties
  exiting?: boolean
  overleafBound?: boolean
  onToggle: RowProps['onToggleAttachmentFolder']
  onRename: RowProps['onRenameAttachmentFolder']
  onDelete?: RowProps['onDeleteAttachmentFolder']
  onRevealAttachment: RowProps['onRevealAttachment']
  onMoveAttachment: RowProps['onMoveAttachment']
}) {
  const [dragOverFolder, setDragOverFolder] = useState(false)
  const [renaming, setRenaming] = useState(false)
  const [value, setValue] = useState(row.name)
  const FolderIcon = row.collapsed ? Folder : FolderOpen
  const icon = overleafBound
    ? <img src="./assets/overleaf.svg" alt="Overleaf" draggable={false} className="size-3.5 shrink-0" />
    : <FolderIcon className="size-3.5 shrink-0" />
  return (
    <ContextMenu.Root key={exiting ? 'exit' : 'active'}>
      <ContextMenu.Trigger asChild>
        <div
          style={style}
          data-paper-id={row.ownerId}
          onDragOver={(e) => {
            if (!Array.from(e.dataTransfer.types).includes('Files'))
              return
            e.preventDefault()
            e.dataTransfer.dropEffect = 'move'
            setDragOverFolder(true)
          }}
          onDragLeave={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node | null))
              setDragOverFolder(false)
          }}
          onDrop={(e) => {
            const transfer = e.dataTransfer
            if (!Array.from(transfer.types).includes('Files'))
              return
            e.preventDefault()
            e.stopPropagation()
            setDragOverFolder(false)
            void resolveAttachmentDragFromTransfer(transfer)
              .then((source) => {
                if (source)
                  onMoveAttachment(source.paperId, source.fileName, row.ownerId, row.path)
              })
              .catch(error => toast.error(String((error as Error)?.message || error)))
          }}
          className={cn(
            'overflow-hidden border-b border-hairline',
            dragOverFolder ? 'bg-accent/8' : 'bg-panel-soft',
          )}
        >
          {renaming
            ? (
                <div
                  className="flex items-center gap-2 pr-3"
                  style={{ height: ROW_HEIGHT, paddingLeft: `calc(var(--spacing-pane-attach) + ${row.depth * 16}px)` }}
                >
                  {row.collapsed
                    ? <ChevronRight size={13} />
                    : <ChevronDown size={13} />}
                  {icon}
                  <Input
                    autoFocus
                    size="inline"
                    className="min-w-0 flex-1 text-sm"
                    value={value}
                    onChange={e => setValue(e.target.value)}
                    onClick={e => e.stopPropagation()}
                    onKeyDown={(e) => {
                      e.stopPropagation()
                      if (e.key === 'Enter') {
                        e.preventDefault()
                        const next = value.trim()
                        if (!next)
                          return
                        if (next === row.name) {
                          setRenaming(false)
                          return
                        }
                        void onRename(row.ownerId, row.path, next).then((ok) => {
                          if (ok)
                            setRenaming(false)
                        })
                      }
                      else if (e.key === 'Escape') {
                        e.preventDefault()
                        setRenaming(false)
                      }
                    }}
                    onBlur={() => setRenaming(false)}
                  />
                </div>
              )
            : (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  aria-expanded={!row.collapsed}
                  className="w-full justify-start gap-2 rounded-none pr-3 pl-0 text-left text-sm"
                  style={{ height: ROW_HEIGHT, paddingLeft: `calc(var(--spacing-pane-attach) + ${row.depth * 16}px)` }}
                  onClick={(e) => {
                    e.stopPropagation()
                    onToggle(row.ownerId, row.path)
                  }}
                >
                  {row.collapsed
                    ? <ChevronRight />
                    : <ChevronDown />}
                  {icon}
                  <span className="min-w-0 truncate">{row.name}</span>
                </Button>
              )}
        </div>
      </ContextMenu.Trigger>
      {!exiting && (
        <ContextMenu.Portal>
          <ContextMenu.Content className={MENU_PANEL_CLS}>
            <ContextMenu.Item
              className={MENU_ITEM_CLS}
              onSelect={() => {
                setValue(row.name)
                setRenaming(true)
              }}
            >
              <Pencil size={13} className="text-muted" />
              重命名
            </ContextMenu.Item>
            <ContextMenu.Item
              className={MENU_ITEM_CLS}
              onSelect={() => onRevealAttachment(row.ownerId, row.path, 'directory')}
            >
              <FolderOpen size={13} className="text-muted" />
              资源管理器打开
            </ContextMenu.Item>
            {onDelete
              ? (
                  <>
                    <ContextMenu.Separator className={MENU_SEPARATOR_CLS} />
                    <ContextMenu.Item
                      className={cn(MENU_ITEM_CLS, 'text-danger-text data-highlighted:bg-danger-soft')}
                      onSelect={() => onDelete(row.ownerId, row.path)}
                    >
                      <Trash2 size={13} />
                      删除文件夹
                    </ContextMenu.Item>
                  </>
                )
              : null}
          </ContextMenu.Content>
        </ContextMenu.Portal>
      )}
    </ContextMenu.Root>
  )
}

/** 下载附件行：进度条/脉冲动画 + 取消钮；失败态整行可点重试。 */
function DownloadRow({
  row,
  style,
  onRetryDownload,
  onCancelDownload,
  onCancelAttachmentCopy,
}: {
  row: Extract<RowItem, { type: 'download' }>
  style: React.CSSProperties
  onRetryDownload: RowProps['onRetryDownload']
  onCancelDownload: RowProps['onCancelDownload']
  onCancelAttachmentCopy: RowProps['onCancelAttachmentCopy']
}) {
  const t = row.task
  const pct
    = t.total > 0
      ? Math.min(100, Math.max(0, (t.received / t.total) * 100))
      : 0
  const isErr = t.status === 'error'
  const canRetry = isErr && t.kind === 'pdf'
  const statusName = DOWNLOAD_KIND_NOUNS[t.kind]
  return (
    <div
      style={style}
      data-paper-id={row.ownerId}
      className={cn(
        'relative overflow-hidden border-b border-hairline bg-panel-soft ',
        canRetry
          ? 'cursor-pointer hover:bg-danger-soft'
          : isErr ? 'bg-danger-soft/30' : 'cursor-default',
      )}
      role={canRetry ? 'button' : undefined}
      tabIndex={canRetry ? 0 : undefined}
      title={isErr
        ? `${t.name}（${statusName}失败：${t.error ?? '未知错误'}）${canRetry ? '，点击重试' : ''}`
        : t.status === 'queued'
          ? `${t.name}（等待复制）`
          : t.name}
      onClick={(e) => {
        e.stopPropagation()
        if (canRetry)
          onRetryDownload(row.p)
      }}
      onKeyDown={(e) => {
        if (canRetry && (e.key === 'Enter' || e.key === ' ')) {
          e.preventDefault()
          e.stopPropagation()
          onRetryDownload(row.p)
        }
      }}
    >
      {isErr
        ? (
            <span
              className="absolute inset-0 bg-[rgba(235,87,87,0.12)]"
              aria-hidden="true"
            />
          )
        : t.total > 0
          ? (
              <span
                className="absolute inset-y-0 left-0 bg-accent/15 transition-[width] duration-200 ease-out"
                style={{ width: `${pct}%` }}
                aria-hidden="true"
              />
            )
          : (
              <span
                className="absolute inset-y-0 left-0 w-full animate-pulse bg-accent/15"
                aria-hidden="true"
              />
            )}
      <div
        style={{ height: ROW_HEIGHT }}
        className="relative flex items-center gap-2.25 pr-3 pl-pane-attach text-base text-text"
      >
        <span className="flex flex-none text-muted">
          {React.createElement(FileText, { size: 14 })}
        </span>
        <span className="min-w-0 flex-1 truncate">{t.name}</span>
        <span className="flex-none text-sm text-faint tabular-nums">
          {isErr
            ? `${statusName}失败`
            : t.total > 0
              ? `${fmtSize(t.total)} · `
              : ''}
          {t.status === 'cancelling'
            ? '正在取消…'
            : t.speed > 0
              ? `${fmtSize(t.speed)}/s`
              : t.status === 'queued'
                ? '等待复制'
                : ''}
        </span>
        {t.kind === 'latex-copy' || isErr
          ? null
          : (
              <Button
                type="button"
                aria-label={t.status === 'cancelling'
                  ? '正在取消…'
                  : `取消${DOWNLOAD_KIND_NOUNS[t.kind]}`}
                title={t.status === 'cancelling'
                  ? '正在取消…'
                  : `取消${DOWNLOAD_KIND_NOUNS[t.kind]}`}
                disabled={t.status === 'cancelling'}
                onClick={(e) => {
                  e.stopPropagation()
                  if (t.kind === 'attachment-copy' && t.batchId)
                    onCancelAttachmentCopy(t.batchId)
                  else if (t.kind === 'pdf')
                    onCancelDownload(row.p.id)
                }}
                variant="ghost"
                size="icon-xs"
                className="size-5"
              >
                <X />
              </Button>
            )}
      </div>
    </div>
  )
}

/** 文件附件行：图标 + 主文件星标 + 就地重命名输入；右键菜单承载翻译/标注/导出/删除等动作。 */
function FileRow({
  row,
  style,
  exiting,
  editing,
  onFileClick,
  onTranslateFile,
  onGenerateLayoutFile,
  onExportMarkdown,
  onRenameStart,
  onRenameCommit,
  onRenameCancel,
  onDeleteFile,
  onOpenExternal,
  onRevealAttachment,
  onSetMainFile,
}: {
  row: Extract<RowItem, { type: 'file' }>
  style: React.CSSProperties
  exiting?: boolean
  editing: RowProps['editing']
  onFileClick: RowProps['onFileClick']
  onTranslateFile?: RowProps['onTranslateFile']
  onGenerateLayoutFile?: RowProps['onGenerateLayoutFile']
  onExportMarkdown?: RowProps['onExportMarkdown']
  onRenameStart: RowProps['onRenameStart']
  onRenameCommit: RowProps['onRenameCommit']
  onRenameCancel: RowProps['onRenameCancel']
  onDeleteFile: RowProps['onDeleteFile']
  onOpenExternal: RowProps['onOpenExternal']
  onRevealAttachment: RowProps['onRevealAttachment']
  onSetMainFile?: RowProps['onSetMainFile']
  onMoveAttachment: RowProps['onMoveAttachment']
}) {
  const f = row.file
  const isEditing
    = editing?.ownerId === row.ownerId && editing?.name === f.fileName
  return (
    <ContextMenu.Root key={exiting ? 'exit' : 'active'}>
      <ContextMenu.Trigger asChild>
        <div
          style={style}
          data-paper-id={row.ownerId}
          className={cn(
            'cursor-pointer overflow-hidden border-b border-hairline hover:bg-hover ',
            'bg-panel-soft',
          )}
          role="button"
          tabIndex={0}
          draggable={!isEditing}
          title={f.fileName}
          onDragStart={e => setAttachmentDrag(e, row.ownerId, f.fileName)}
          onClick={(e) => {
            e.stopPropagation()
            if (!isEditing)
              onFileClick(row.ownerId, f.fileName)
          }}
          onKeyDown={(e) => {
            if (!isEditing && (e.key === 'Enter' || e.key === ' ')) {
              e.preventDefault()
              e.stopPropagation()
              onFileClick(row.ownerId, f.fileName)
            }
          }}
        >
          <div
            style={{ height: ROW_HEIGHT, paddingLeft: `calc(var(--spacing-pane-attach) + ${row.depth * 16}px)` }}
            className="flex items-center gap-2.25 pr-3 text-base text-text"
          >
            <span className="flex flex-none text-muted">
              <FileIcon fileName={f.fileName} size={14} />
            </span>
            {f.isMain
              ? (
                  <span className="flex flex-none text-accent" title="主文件">
                    <Star size={12} className="fill-accent" />
                  </span>
                )
              : null}
            {isEditing
              ? (
                  <Input
                    size="inline"
                    className="w-auto"
                    defaultValue={f.fileName.split(/[\\/]/).pop() ?? f.fileName}
                    autoFocus
                    onClick={e => e.stopPropagation()}
                    onKeyDown={(e) => {
                      e.stopPropagation()
                      if (e.key === 'Enter') {
                        e.preventDefault()
                        onRenameCommit(
                          row.ownerId,
                          f.fileName,
                          (e.currentTarget).value,
                        )
                      }
                      else if (e.key === 'Escape') {
                        e.preventDefault()
                        onRenameCancel()
                      }
                    }}
                    onBlur={() => onRenameCancel()}
                  />
                )
              : (
                  <span className="min-w-0 flex-1 truncate">{f.fileName.split(/[\\/]/).pop() ?? f.fileName}</span>
                )}
            <span className="flex-none text-sm text-faint tabular-nums">
              {fmtSize(f.size)}
            </span>
          </div>
        </div>
      </ContextMenu.Trigger>
      {!exiting && (
        <ContextMenu.Portal>
          <ContextMenu.Content className={MENU_PANEL_CLS}>
            {onTranslateFile && f.ext === 'pdf'
              ? (
                  <ContextMenu.Item
                    className={MENU_ITEM_CLS}
                    onSelect={() => onTranslateFile(row.ownerId, f.id, f.fileName)}
                  >
                    <Languages size={13} className="text-muted" />
                    翻译为中文
                  </ContextMenu.Item>
                )
              : null}
            {onGenerateLayoutFile && f.ext === 'pdf'
              ? (
                  <ContextMenu.Item
                    className={MENU_ITEM_CLS}
                    onSelect={() => onGenerateLayoutFile(row.ownerId, f.id)}
                  >
                    <ScanSearch size={13} className="text-muted" />
                    生成检测标注 PDF
                  </ContextMenu.Item>
                )
              : null}
            {onExportMarkdown && f.ext === 'pdf'
              ? (
                  <ContextMenu.Item
                    className={MENU_ITEM_CLS}
                    onSelect={() => onExportMarkdown(row.ownerId, f.id, f.fileName)}
                  >
                    <FileText size={13} className="text-muted" />
                    转成 Markdown
                  </ContextMenu.Item>
                )
              : null}
            {isNoteAttachment(f.fileName)
              ? <AttachmentCloudDocsMenu paperId={row.ownerId} fileName={f.fileName} />
              : null}
            {onSetMainFile && !f.isMain
              ? (
                  <ContextMenu.Item
                    className={MENU_ITEM_CLS}
                    onSelect={() => onSetMainFile(row.ownerId, f.id)}
                  >
                    <Star size={13} className="text-muted" />
                    设为主文件
                  </ContextMenu.Item>
                )
              : null}
            <ContextMenu.Item
              className={MENU_ITEM_CLS}
              onSelect={() => onRenameStart(row.ownerId, f.fileName)}
            >
              <Pencil size={13} className="text-muted" />
              重命名
            </ContextMenu.Item>
            <ContextMenu.Separator className={MENU_SEPARATOR_CLS} />
            {onOpenExternal
              ? (
                  <ContextMenu.Item
                    className={MENU_ITEM_CLS}
                    onSelect={() => onOpenExternal(row.ownerId, f.fileName)}
                  >
                    <ExternalLink size={13} className="text-muted" />
                    使用默认应用打开
                  </ContextMenu.Item>
                )
              : null}
            <ContextMenu.Item
              className={MENU_ITEM_CLS}
              onSelect={() => onRevealAttachment(row.ownerId, f.fileName)}
            >
              <FolderOpen size={13} className="text-muted" />
              资源管理器打开
            </ContextMenu.Item>
            <ContextMenu.Item
              className={MENU_ITEM_CLS}
              onSelect={() => onDeleteFile(row.ownerId, f.fileName)}
            >
              <Trash2 size={13} className="text-danger-text" />
              删除文件
            </ContextMenu.Item>
          </ContextMenu.Content>
        </ContextMenu.Portal>
      )}
    </ContextMenu.Root>
  )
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
    onCreateNote,
    onCreateCanvas,
    onCreateWhiteboard,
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
    onMoveAttachment,
    isSelected,
    onToggleSelect,
  } = props
  const { tagIndex = EMPTY_TAG_INDEX } = props
  const [dragOverRoot, setDragOverRoot] = useState(false)

  /* 列序/显隐/宽度/拖拽全局配置：行 grid 模板与单元格集合都由它派生 */
  const order = useListColumnsStore(s => s.order)
  const hidden = useListColumnsStore(s => s.hidden)
  const widths = useListColumnsStore(s => s.widths)
  const drag = useListColumnsStore(s => s.drag)
  const settle = useListColumnsStore(s => s.settle)
  const resize = useListColumnsStore(s => s.resize)
  const trackSpace = useTrackSpace()
  const visible = useMemo(() => visibleColumns(order, hidden), [order, hidden])
  const template = useMemo(
    () => gridTemplate(visible, widths, trackSpace, resize?.eff),
    [visible, widths, trackSpace, resize],
  )
  // 各固定列的实际轨道宽（与 template 同源），供标签格按列宽铺满 chip
  const effWidths = useMemo(
    () => resize?.eff ?? fitWidths(visible, widths, trackSpace),
    [visible, widths, trackSpace, resize],
  )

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
      || onCreateNote
      || onCreateCanvas
      || onCreateWhiteboard
      || onCreateLatex
      || onCreateOverleaf
      || onDeletePaper
      || onTogglePin
    )
    const hasContextMenu = hasMoreMenu || !!onRefreshAttachments
    const body = (
      <div
        {...(ariaAttributes || {})}
        style={{
          ...style,
          gridTemplateColumns: template,
        }}
        className={cn(
          ROW_BASE,
          p.id === selId
            ? ' bg-selected'
            : '',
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
              colWidth={effWidths[col.id]}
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
              onCreateNote={onCreateNote}
              onCreateCanvas={onCreateCanvas}
              onCreateWhiteboard={onCreateWhiteboard}
              onCreateLatex={onCreateLatex}
              onCreateOverleaf={onCreateOverleaf}
              onToggleGroup={onToggleGroup}
              onRemoveFromGroup={onRemoveFromGroup}
              onDeletePaper={onDeletePaper}
              onTogglePin={onTogglePin}
              onRefreshAttachments={onRefreshAttachments}
            />
          </ContextMenu.Content>
        </ContextMenu.Portal>
      </ContextMenu.Root>
    )
  }

  /* 附件行按形态分派：state/empty、download、file 各自独立组件（见下方），Row 只留论文行 */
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

export function Row({ index, rows, ...props }: Omit<RowProps, 'row'> & {
  index: number
  rows: RowItem[]
}) {
  const row = rows[index]
  return row
    ? <PaperRowContent {...props} row={row} />
    : <div style={props.style} />
}
