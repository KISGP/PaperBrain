import * as ContextMenu from '@radix-ui/react-context-menu'
import { Button } from '@renderer/components/ui/Button'
import FileIcon from '@renderer/components/ui/FileIcon'
import { Input } from '@renderer/components/ui/Input'
import AttachmentCloudDocsMenu from '@renderer/features/papers/components/AttachmentCloudDocsMenu'
import { resolveAttachmentDragFromTransfer, setAttachmentDrag } from '@renderer/features/papers/components/attachmentDrag'
import { cn } from '@renderer/lib/cn'
import { fmtBytes } from '@renderer/lib/format'
import { DOWNLOAD_KIND_NOUNS } from '@renderer/store/downloads'
import { MENU_PANEL_CLS, MENU_SEPARATOR_CLS, menuItemCls } from '@renderer/styles/menu'
import { isNoteAttachment } from '@shared/lib/attachmentKinds'
import Overleaf from '@thesvg/react/overleaf'
import {
  ChevronDown,
  ChevronRight,
  ExternalLink,
  FileText,
  Folder,
  FolderOpen,
  Languages,
  Pencil,
  ScanSearch,
  Star,
  Trash2,
  X,
} from 'lucide-react'
import React, { useState } from 'react'
import toast from 'react-hot-toast'
import { type RowProps } from './PaperListRow'
import { ROW_HEIGHT, type RowItem } from './PaperTableModel'

const MENU_ITEM_CLS = menuItemCls(false)

/* ---------- 附件行（state/empty/download/folder/file）：外层为虚拟列表槽位（行高按动画进度给出，裁切揭示），
   内层固定 40px 排版。内层高度必须取 ROW_HEIGHT（px 常量）而非 h-10：系统文本缩放会放大根字号，
   rem 高度随之超过槽位，内容居中位置整体下沉且越界部分被下一行遮盖 ---------- */

/** state/empty 附件行（纯文字提示）。 */
export function StateRow({ row, style }: {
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
export function FolderRow({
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
    ? <Overleaf aria-hidden="true" className="size-3.5 shrink-0" />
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
export function DownloadRow({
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
              ? `${fmtBytes(t.total)} · `
              : ''}
          {t.status === 'cancelling'
            ? '正在取消…'
            : t.speed > 0
              ? `${fmtBytes(t.speed)}/s`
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
export function FileRow({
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
              {fmtBytes(f.size)}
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
