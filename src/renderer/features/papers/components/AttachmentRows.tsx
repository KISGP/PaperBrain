import * as ContextMenu from '@radix-ui/react-context-menu'
import { Button } from '@renderer/components/ui/Button'
import FileIcon from '@renderer/components/ui/FileIcon'
import { Input } from '@renderer/components/ui/Input'
import AttachmentCloudDocsMenu from '@renderer/features/papers/components/AttachmentCloudDocsMenu'
import { resolveAttachmentDragFromTransfer, setAttachmentDrag } from '@renderer/features/papers/components/attachmentDrag'
import { cn } from '@renderer/lib/cn'
import { fmtBytes } from '@renderer/lib/format'
import { DOWNLOAD_KIND_NOUNS } from '@renderer/store/downloads'
import { AttachmentRows as skin } from '@renderer/themes/parts/papers'
import { MENU_PANEL_CLS, MENU_SEPARATOR_CLS, menuItemCls } from '@renderer/themes/shared/menu'
import Surface from '@renderer/themes/Surface'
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
      className={cn('overflow-hidden', skin.divBorderB)}
      title={row.title || ''}
    >
      <div
        style={{ height: ROW_HEIGHT }}
        className={cn('flex items-center', skin.secondary)}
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
    ? <Overleaf aria-hidden="true" className={cn('shrink-0', skin.Overleaf)} />
    : <FolderIcon className={cn('shrink-0', skin.FolderIcon)} />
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
            'overflow-hidden',
            skin.divBorderB2,
            dragOverFolder ? skin.divBgAccent : skin.divBgPanelSoft,
          )}
        >
          {renaming
            ? (
                <div
                  className={cn('flex items-center', skin.container)}
                  style={{ height: ROW_HEIGHT, paddingLeft: `calc(var(--spacing-pane-attach) + ${row.depth * 16}px)` }}
                >
                  {row.collapsed
                    ? <ChevronRight size={13} />
                    : <ChevronDown size={13} />}
                  {icon}
                  <Input
                    autoFocus
                    size="inline"
                    className={cn('min-w-0 flex-1', skin.Input)}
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
                  className={cn('w-full justify-start text-left', skin.action)}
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
                  <span className={cn('min-w-0', skin.label)}>{row.name}</span>
                </Button>
              )}
        </div>
      </ContextMenu.Trigger>
      {!exiting && (
        <ContextMenu.Portal>
          <ContextMenu.Content className={MENU_PANEL_CLS}>
            <Surface variant="menu" />
            <ContextMenu.Item
              className={MENU_ITEM_CLS}
              onSelect={() => {
                setValue(row.name)
                setRenaming(true)
              }}
            >
              <Pencil size={13} className={skin.Pencil} />
              重命名
            </ContextMenu.Item>
            <ContextMenu.Item
              className={MENU_ITEM_CLS}
              onSelect={() => onRevealAttachment(row.ownerId, row.path, 'directory')}
            >
              <FolderOpen size={13} className={skin.FolderOpen} />
              资源管理器打开
            </ContextMenu.Item>
            {onDelete
              ? (
                  <>
                    <ContextMenu.Separator className={MENU_SEPARATOR_CLS} />
                    <ContextMenu.Item
                      className={cn(MENU_ITEM_CLS, skin.ContextMenuItem)}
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
        'relative overflow-hidden',
        skin.divBorderB,
        canRetry
          ? ['cursor-pointer', skin.action2]
          : isErr ? skin.divBgDangerSoft : 'cursor-default',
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
              className={cn('absolute inset-0', skin.spanBg)}
              aria-hidden="true"
            />
          )
        : t.total > 0
          ? (
              <span
                className={cn('absolute inset-y-0 left-0', skin.spanBgAccent)}
                style={{ width: `${pct}%` }}
                aria-hidden="true"
              />
            )
          : (
              <span
                className={cn('absolute inset-y-0 left-0 w-full', skin.spanAnimatePulse)}
                aria-hidden="true"
              />
            )}
      <div
        style={{ height: ROW_HEIGHT }}
        className={cn('relative flex items-center', skin.container2)}
      >
        <span className={cn('flex flex-none', skin.secondary2)}>
          {React.createElement(FileText, { size: 14 })}
        </span>
        <span className={cn('min-w-0 flex-1', skin.label)}>{t.name}</span>
        <span className={cn('flex-none', skin.hint)}>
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
                className={skin.action3}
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
            'cursor-pointer overflow-hidden',
            skin.divBorderB3,
            skin.divBgPanelSoft,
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
            className={cn('flex items-center', skin.container3)}
          >
            <span className={cn('flex flex-none', skin.secondary2)}>
              <FileIcon fileName={f.fileName} size={14} />
            </span>
            {f.isMain
              ? (
                  <span className={cn('flex flex-none', skin.accent)} title="主文件">
                    <Star size={12} className={skin.Star} />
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
                  <span className={cn('min-w-0 flex-1', skin.label)}>{f.fileName.split(/[\\/]/).pop() ?? f.fileName}</span>
                )}
            <span className={cn('flex-none', skin.hint)}>
              {fmtBytes(f.size)}
            </span>
          </div>
        </div>
      </ContextMenu.Trigger>
      {!exiting && (
        <ContextMenu.Portal>
          <ContextMenu.Content className={MENU_PANEL_CLS}>
            <Surface variant="menu" />
            {onTranslateFile && f.ext === 'pdf'
              ? (
                  <ContextMenu.Item
                    className={MENU_ITEM_CLS}
                    onSelect={() => onTranslateFile(row.ownerId, f.id, f.fileName)}
                  >
                    <Languages size={13} className={skin.Languages} />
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
                    <ScanSearch size={13} className={skin.ScanSearch} />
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
                    <FileText size={13} className={skin.FileText} />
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
                    <Star size={13} className={skin.Star2} />
                    设为主文件
                  </ContextMenu.Item>
                )
              : null}
            <ContextMenu.Item
              className={MENU_ITEM_CLS}
              onSelect={() => onRenameStart(row.ownerId, f.fileName)}
            >
              <Pencil size={13} className={skin.Pencil} />
              重命名
            </ContextMenu.Item>
            <ContextMenu.Separator className={MENU_SEPARATOR_CLS} />
            {onOpenExternal
              ? (
                  <ContextMenu.Item
                    className={MENU_ITEM_CLS}
                    onSelect={() => onOpenExternal(row.ownerId, f.fileName)}
                  >
                    <ExternalLink size={13} className={skin.ExternalLink} />
                    使用默认应用打开
                  </ContextMenu.Item>
                )
              : null}
            <ContextMenu.Item
              className={MENU_ITEM_CLS}
              onSelect={() => onRevealAttachment(row.ownerId, f.fileName)}
            >
              <FolderOpen size={13} className={skin.FolderOpen} />
              资源管理器打开
            </ContextMenu.Item>
            <ContextMenu.Item
              className={MENU_ITEM_CLS}
              onSelect={() => onDeleteFile(row.ownerId, f.fileName)}
            >
              <Trash2 size={13} className={skin.Trash2} />
              删除文件
            </ContextMenu.Item>
          </ContextMenu.Content>
        </ContextMenu.Portal>
      )}
    </ContextMenu.Root>
  )
}
