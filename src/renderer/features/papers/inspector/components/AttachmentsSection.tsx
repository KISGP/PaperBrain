/**
 * @description 详情面板「附件」分区：列出论文附件登记行（详情载荷注入），支持打开/定位/重命名/删除，右上「添加」与拖入添加。
 */

import type React from 'react'
import * as ContextMenu from '@radix-ui/react-context-menu'
import { useApp } from '@renderer/app/hooks/useApp'
import { Button } from '@renderer/components/ui/Button'
import FileIcon from '@renderer/components/ui/FileIcon'
import { Input } from '@renderer/components/ui/Input'
import { ModalPresence } from '@renderer/components/ui/ModalShell'
import ConfirmDialog from '@renderer/components/widget/ConfirmDialog'
import FileTree from '@renderer/components/widget/file-tree/FileTree'
import { type FileTreeDirectoryNode, type FileTreeNode } from '@renderer/components/widget/file-tree/types'
import { useCloudDocsConnections } from '@renderer/features/cloud-docs/useCloudDocsConnections'
import AttachmentCloudDocsMenu from '@renderer/features/papers/components/AttachmentCloudDocsMenu'
import {
  resolveAttachmentDragFromTransfer,
  setAttachmentDrag,
} from '@renderer/features/papers/components/attachmentDrag'
import { IconBtn, Section } from '@renderer/features/papers/inspector/components/primitives'
import { invalidateAttachments, useAttachmentsStore } from '@renderer/features/papers/store/attachments'
import { cn } from '@renderer/lib/cn'
import { attachmentSourcesFromDataTransfer } from '@renderer/lib/ipc'
import { MENU_PANEL_CLS, menuItemCls } from '@renderer/styles/menu'
import { isNoteAttachment, opensInReader } from '@shared/lib/attachmentKinds'
import { type AttachmentFile, type AttachmentRevealTarget, type AttachmentSource } from '@shared/types'
import { useQueryClient } from '@tanstack/react-query'
import { ChevronDown, ChevronRight, Folder, FolderOpen, Pencil, Plus, Star, Trash2 } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import toast from 'react-hot-toast'

const EMPTY_DIRECTORIES: string[] = []

/**
 * @description 论文详情抽屉里的附件分区。
 * @remarks PDF/笔记/画布走阅读窗打开，其它类型交系统默认程序；任何增删后失效详情查询以刷新附件。
 */
export default function AttachmentsSection({
  paperId,
  attachments,
  collapsed,
  onToggle,
}: {
  paperId: string
  attachments: AttachmentFile[]
  collapsed: boolean
  onToggle: () => void
}) {
  const { settings } = useApp()
  const qc = useQueryClient()
  const { connectedProviders } = useCloudDocsConnections()
  const directories = useAttachmentsStore(s => s.byId[paperId]?.directories ?? EMPTY_DIRECTORIES)

  useEffect(() => {
    void useAttachmentsStore.getState().load(paperId)
  }, [paperId])

  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const [editing, setEditing] = useState<{ name: string, value: string } | null>(null)
  const [editingFolder, setEditingFolder] = useState<{ path: string, value: string } | null>(null)
  const [dragOver, setDragOver] = useState(false)
  const [dragOverRoot, setDragOverRoot] = useState(false)
  const [dragOverFolder, setDragOverFolder] = useState<string | null>(null)
  const [delPrompt, setDelPrompt] = useState<{
    name: string
    annotations: number | null
    figures: number | null
  } | null>(null)

  const tree = useMemo(() => {
    const root: FileTreeDirectoryNode<AttachmentFile> = {
      kind: 'directory',
      name: '',
      path: '',
      children: [],
    }
    const folders = new Map<string, FileTreeDirectoryNode<AttachmentFile>>([
      ['', root],
    ])
    const ensureFolder = (path: string): FileTreeDirectoryNode<AttachmentFile> => {
      const parts = path.split(/[\\/]/).filter(Boolean)
      let parent = root
      let prefix = ''
      for (const part of parts) {
        prefix = prefix
          ? `${prefix}/${part}`
          : part
        let folder = folders.get(prefix)
        if (!folder) {
          folder = {
            kind: 'directory',
            name: part,
            path: prefix,
            children: [],
          }
          folders.set(prefix, folder)
          parent.children.push(folder)
        }
        parent = folder
      }
      return parent
    }
    for (const directory of directories)
      ensureFolder(directory)
    const list = [...attachments].sort(
      (a, b) =>
        String(a.createdAt ?? '').localeCompare(String(b.createdAt ?? ''))
        || a.fileName.localeCompare(b.fileName),
    )
    for (const file of list) {
      const parts = file.fileName.split(/[\\/]/).filter(Boolean)
      const parent = ensureFolder(parts.slice(0, -1).join('/'))
      const name = parts.at(-1) ?? file.fileName
      const fileNode: FileTreeNode<AttachmentFile> = {
        kind: 'file',
        name,
        path: file.fileName,
        data: file,
      }
      parent.children.push(fileNode)
    }
    const sortChildren = (node: FileTreeDirectoryNode<AttachmentFile>): void => {
      node.children.sort((a, b) => {
        if (a.kind !== b.kind) {
          return a.kind === 'directory'
            ? -1
            : 1
        }
        return a.name.localeCompare(b.name, 'zh-CN', { numeric: true, sensitivity: 'base' })
      })
      node.children.forEach((child) => {
        if (child.kind === 'directory')
          sortChildren(child)
      })
    }
    sortChildren(root)
    return root.children
  }, [attachments, directories])

  const reload = () => invalidateAttachments(paperId)

  const open = (name: string) => {
    try {
      if (opensInReader(name)) {
        window.api.openReader(paperId, name).catch(e => toast.error(String((e as Error)?.message || e)))
      }
      else {
        window.api.openAttachment(paperId, name).catch(e => toast.error(String((e as Error)?.message || e)))
      }
    }
    catch (e) {
      toast.error(String((e as Error)?.message || e))
    }
  }

  const reveal = (name: string, target: AttachmentRevealTarget = 'file') => {
    window.api
      .revealAttachment(paperId, name, target)
      .then((r) => {
        if (r?.error)
          toast.error(r.error)
      })
      .catch(e => toast.error(String((e as Error)?.message || e)))
  }

  // 把某附件设为主文件：切换主后会清旧主图表并重提取新主，需刷新附件与图表
  const setMain = async (attachmentId: string): Promise<void> => {
    try {
      const r = await window.api.setMainAttachment(paperId, attachmentId)
      if (r?.error) {
        toast.error(r.error)
        return
      }
      toast.success('已设为主文件')
      reload()
      void qc.invalidateQueries({
        queryKey: ['figures'],
      })
    }
    catch (e) {
      toast.error(String((e as Error)?.message || e))
    }
  }

  const commitRename = async (): Promise<void> => {
    const ed = editing
    if (!ed)
      return
    const nn = ed.value.trim()
    setEditing(null)
    const parent = ed.name.includes('/')
      ? ed.name.slice(0, ed.name.lastIndexOf('/') + 1)
      : ''
    const nextName = `${parent}${nn}`
    if (!nn || nextName === ed.name)
      return
    try {
      const r = await window.api.renameAttachment(paperId, ed.name, nn)
      if (r?.error) {
        toast.error(r.error)
        return
      }
      toast.success('已重命名')
      reload()
    }
    catch (e) {
      toast.error(String((e as Error)?.message || e))
    }
  }

  const commitFolderRename = async (): Promise<void> => {
    const editingValue = editingFolder
    if (!editingValue)
      return
    const newName = editingValue.value.trim()
    if (!newName || newName === editingValue.path.split('/').pop()) {
      setEditingFolder(null)
      return
    }
    try {
      const result = await window.api.renameAttachmentFolder(paperId, editingValue.path, newName)
      if (result?.error) {
        toast.error(result.error)
        return
      }
      if (result?.warning)
        toast.error(result.warning)
      else toast.success('子文件夹已重命名')
      setEditingFolder(null)
      reload()
    }
    catch (e) {
      toast.error(String((e as Error)?.message || e))
    }
  }

  const doDelete = async (name: string): Promise<void> => {
    try {
      const r = await window.api.deleteAttachment(paperId, name)
      if (r?.error) {
        toast.error(r.error)
        return
      }
      toast.success('已移入回收站')
      reload()
    }
    catch (e) {
      toast.error(String((e as Error)?.message || e))
    }
  }

  // 删除入口：有图表/标注且开启提醒时先弹确认；统计失败弹无计数版（守卫永不缺席）
  const requestDelete = async (name: string): Promise<void> => {
    if (settings.attachmentDeleteWarn === false) {
      void doDelete(name)
      return
    }
    try {
      const [anns, figs] = await Promise.all([
        window.api.listAnnotations(paperId, name),
        window.api.listFigures(paperId),
      ])
      const annotations = Array.isArray(anns)
        ? anns.length
        : null
      const figures = figs
        ? (figs.figures ?? []).filter(f => f.pdfName === name).length
        : null
      // null = 统计不可得：按「可能有关联数据」处理，弹无计数版确认
      if (annotations == null || figures == null || annotations > 0 || figures > 0) {
        setDelPrompt({ name, annotations, figures })
        return
      }
    }
    catch {
      setDelPrompt({ name, annotations: null, figures: null })
      return
    }
    void doDelete(name)
  }

  const addSources = async (sources: AttachmentSource[], directoryPaths: string[] = []): Promise<void> => {
    if (!sources.length && !directoryPaths.length)
      return
    try {
      const r = await window.api.attachFile(paperId, sources, directoryPaths)
      if (r?.error) {
        toast.error(r.error)
        return
      }
      const n = r?.queued ?? 0
      const d = r?.directoriesCreated ?? 0
      const s = r?.skipped?.length ?? 0
      if (n > 0 || d > 0) {
        toast.success(d > 0
          ? `已添加 ${n} 个附件和 ${d} 个文件夹`
          : `已添加 ${n} 个附件`)
        reload()
      }
      if (s > 0)
        toast.error(`${s} 个文件被跳过`)
      if (n === 0 && d === 0 && s === 0)
        toast.error('未添加任何附件')
    }
    catch (e) {
      toast.error(String((e as Error)?.message || e))
    }
  }

  const moveAttachment = async (
    sourcePaperId: string,
    fileName: string,
    targetFolder: string,
  ): Promise<void> => {
    if (sourcePaperId !== paperId) {
      toast.error('附件只能移动到同一论文的文件夹')
      return
    }
    const parent = fileName.includes('/')
      ? fileName.slice(0, fileName.lastIndexOf('/'))
      : ''
    if (parent === targetFolder)
      return
    try {
      const result = await window.api.moveAttachment(paperId, fileName, targetFolder)
      if (result?.error) {
        toast.error(result.error)
        return
      }
      if (result?.warning)
        toast.error(result.warning)
      else toast.success('附件已移动')
      reload()
    }
    catch (e) {
      toast.error(String((e as Error)?.message || e))
    }
  }

  const onPickFiles = (e: React.ChangeEvent<HTMLInputElement>) => {
    const fl = e.target.files
    if (!fl)
      return
    const sources = Array.from(fl)
      .map((file) => {
        const sourcePath = window.api.pathForFile(file)
        return sourcePath
          ? { sourcePath, relativePath: file.name }
          : null
      })
      .filter((source): source is AttachmentSource => source !== null)
    e.target.value = ''
    void addSources(sources)
  }

  const onDrop = (e: React.DragEvent) => {
    if (!Array.from(e.dataTransfer.types).includes('Files'))
      return
    const target = e.target instanceof Element
      ? e.target.closest<HTMLElement>('[data-attachment-paper-id][data-attachment-file-name]')
      : null
    e.preventDefault()
    e.stopPropagation()
    setDragOver(false)
    const transfer = e.dataTransfer
    void resolveAttachmentDragFromTransfer(transfer)
      .then((source) => {
        if (
          source
          && source.paperId === target?.dataset.attachmentPaperId
          && source.fileName === target?.dataset.attachmentFileName
        ) {
          return
        }
        if (source)
          return moveAttachment(source.paperId, source.fileName, '')
        return attachmentSourcesFromDataTransfer(transfer)
          .then(({ files, directories }) => addSources(files, directories))
      })
      .catch(error => toast.error(String((error as Error)?.message || error)))
  }

  const addButton = (
    <>
      <input ref={fileInputRef} type="file" multiple className="hidden" onChange={onPickFiles} />
      <div className="flex items-center gap-1">
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label="添加附件"
          title="添加附件"
          className="size-5.25 rounded-md [&_svg]:size-3.5"
          onClick={() => fileInputRef.current?.click()}
        >
          <Plus />
        </Button>
      </div>
    </>
  )

  return (
    <div
      className={dragOverRoot ? 'rounded-md ring-1 ring-accent-line' : ''}
      onDragOver={(e) => {
        if (!Array.from(e.dataTransfer.types).includes('Files'))
          return
        if (e.target instanceof Element && e.target.closest('[data-attachment-drop-target]'))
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
        if (e.target instanceof Element && e.target.closest('[data-attachment-drop-target]'))
          return
        e.preventDefault()
        e.stopPropagation()
        setDragOverRoot(false)
        void resolveAttachmentDragFromTransfer(transfer)
          .then((source) => {
            if (source)
              return moveAttachment(source.paperId, source.fileName, '')
            return attachmentSourcesFromDataTransfer(transfer)
              .then(({ files, directories }) => addSources(files, directories))
          })
          .catch(error => toast.error(String((error as Error)?.message || error)))
      }}
    >
      <Section label="附件" action={addButton} collapsible collapsed={collapsed} onToggle={onToggle}>
        <div
          className={cn(
            'flex flex-col gap-0.5 rounded-md',
            dragOver && 'bg-hover ring-1 ring-accent-line',
          )}
          onDragOver={(e) => {
            if (!Array.from(e.dataTransfer.types).includes('Files'))
              return
            e.preventDefault()
            e.stopPropagation()
            if (!dragOver)
              setDragOver(true)
          }}
          onDragLeave={(e) => {
            if (e.currentTarget === e.target)
              setDragOver(false)
          }}
          onDrop={onDrop}
        >
          {tree.length === 0
            ? (
                <div className="px-1.5 py-2 text-sm text-faint">拖入文件到此处，或点右上「添加」。</div>
              )
            : (
                <FileTree
                  nodes={tree}
                  initiallyCollapsed
                  renderDirectory={({ node, depth, collapsed: isCollapsed, toggle, children }) => (
                    <ContextMenu.Root>
                      <ContextMenu.Trigger asChild>
                        <div
                          data-attachment-drop-target
                          className={dragOverFolder === node.path
                            ? 'rounded-md bg-accent/8 ring-1 ring-accent-line'
                            : ''}
                          onDragOver={(e) => {
                            if (!Array.from(e.dataTransfer.types).includes('Files'))
                              return
                            e.preventDefault()
                            e.dataTransfer.dropEffect = 'move'
                            setDragOverFolder(node.path)
                          }}
                          onDragLeave={(e) => {
                            if (!e.currentTarget.contains(e.relatedTarget as Node | null))
                              setDragOverFolder(null)
                          }}
                          onDrop={(e) => {
                            const transfer = e.dataTransfer
                            if (!Array.from(transfer.types).includes('Files'))
                              return
                            e.preventDefault()
                            e.stopPropagation()
                            setDragOverFolder(null)
                            void resolveAttachmentDragFromTransfer(transfer)
                              .then((source) => {
                                if (source)
                                  return moveAttachment(source.paperId, source.fileName, node.path)
                                return attachmentSourcesFromDataTransfer(transfer)
                                  .then(({ files, directories }) => addSources(files, directories))
                              })
                              .catch(error => toast.error(String((error as Error)?.message || error)))
                          }}
                        >
                          {editingFolder?.path === node.path
                            ? (
                                <div
                                  className="flex items-center gap-1.5 rounded-md py-1 pr-1.5"
                                  style={{ paddingLeft: 6 + depth * 14 }}
                                >
                                  {isCollapsed
                                    ? <ChevronRight size={13} />
                                    : <ChevronDown size={13} />}
                                  {isCollapsed
                                    ? <Folder size={14} />
                                    : <FolderOpen size={14} />}
                                  <Input
                                    autoFocus
                                    size="inline"
                                    className="min-w-0 flex-1"
                                    value={editingFolder.value}
                                    onChange={e => setEditingFolder({ path: node.path, value: e.target.value })}
                                    onKeyDown={(e) => {
                                      if (e.key === 'Enter') {
                                        e.preventDefault()
                                        void commitFolderRename()
                                      }
                                      else if (e.key === 'Escape') {
                                        e.preventDefault()
                                        setEditingFolder(null)
                                      }
                                    }}
                                    onBlur={() => setEditingFolder(null)}
                                  />
                                </div>
                              )
                            : (
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="sm"
                                  aria-expanded={!isCollapsed}
                                  className="h-auto w-full justify-start gap-1.5 rounded-none py-1 pr-1.5 pl-0 text-left text-sm"
                                  style={{ paddingLeft: 6 + depth * 14 }}
                                  onClick={toggle}
                                >
                                  {isCollapsed
                                    ? <ChevronRight />
                                    : <ChevronDown />}
                                  {isCollapsed
                                    ? <Folder />
                                    : <FolderOpen />}
                                  <span className="min-w-0 flex-1 truncate">{node.name}</span>
                                </Button>
                              )}
                        </div>
                      </ContextMenu.Trigger>
                      <ContextMenu.Portal>
                        <ContextMenu.Content className={MENU_PANEL_CLS}>
                          <ContextMenu.Item
                            className={menuItemCls(false)}
                            onSelect={() => setEditingFolder({ path: node.path, value: node.name })}
                          >
                            <Pencil size={13} className="text-muted" />
                            重命名
                          </ContextMenu.Item>
                          <ContextMenu.Item
                            className={menuItemCls(false)}
                            onSelect={() => reveal(node.path, 'directory')}
                          >
                            <FolderOpen size={13} className="text-muted" />
                            资源管理器打开
                          </ContextMenu.Item>
                        </ContextMenu.Content>
                      </ContextMenu.Portal>
                      {children}
                    </ContextMenu.Root>
                  )}
                  renderFile={({ node, depth }) => {
                    const f = node.data
                    const isEdit = editing?.name === f.fileName
                    const row = (
                      <div
                        data-attachment-drop-target
                        data-attachment-paper-id={paperId}
                        data-attachment-file-name={f.fileName}
                        className="group flex items-center gap-2 rounded-md py-1 pr-1.5 hover:bg-hover"
                        style={{ paddingLeft: 22 + depth * 14 }}
                        draggable={!isEdit}
                        onDragStart={e => setAttachmentDrag(e, paperId, f.fileName)}
                      >
                        <FileIcon fileName={f.fileName} size={15} className="flex-none text-muted" />
                        {f.isMain
                          ? (
                              <Star size={13} className="flex-none fill-accent text-accent" aria-label="主文件" />
                            )
                          : null}
                        {isEdit
                          ? (
                              <Input
                                autoFocus
                                size="inline"
                                className="min-w-0 flex-1"
                                value={editing.value}
                                onChange={e => setEditing({ name: f.fileName, value: e.target.value })}
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter') {
                                    e.preventDefault()
                                    void commitRename()
                                  }
                                  else if (e.key === 'Escape') {
                                    e.preventDefault()
                                    setEditing(null)
                                  }
                                }}
                                onBlur={() => void commitRename()}
                              />
                            )
                          : (
                              <Button
                                variant="ghost"
                                type="button"
                                className="h-auto min-w-0 flex-1 justify-start truncate p-0 text-left text-base text-text hover:underline"
                                title={f.fileName}
                                onClick={() => open(f.fileName)}
                              >
                                {node.name}
                              </Button>
                            )}
                        <div className="flex flex-none items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100">
                          {!f.isMain
                            ? (
                                <IconBtn title="设为主文件" onClick={() => void setMain(f.id)}>
                                  <Star />
                                </IconBtn>
                              )
                            : null}
                          <IconBtn title="在资源管理器中显示" onClick={() => reveal(f.fileName)}>
                            <FolderOpen />
                          </IconBtn>
                          <IconBtn title="重命名" onClick={() => setEditing({ name: f.fileName, value: node.name })}>
                            <Pencil />
                          </IconBtn>
                          <IconBtn title="删除" onClick={() => void requestDelete(f.fileName)}>
                            <Trash2 />
                          </IconBtn>
                        </div>
                      </div>
                    )
                    if (isEdit || !isNoteAttachment(f.fileName) || !connectedProviders.length)
                      return row
                    return (
                      <ContextMenu.Root>
                        <ContextMenu.Trigger asChild>{row}</ContextMenu.Trigger>
                        <ContextMenu.Portal>
                          <ContextMenu.Content className={MENU_PANEL_CLS}>
                            <AttachmentCloudDocsMenu paperId={paperId} fileName={f.fileName} />
                          </ContextMenu.Content>
                        </ContextMenu.Portal>
                      </ContextMenu.Root>
                    )
                  }}
                />
              )}
        </div>
        <ModalPresence>
          {delPrompt
            ? (
                <ConfirmDialog
                  title="删除附件？"
                  onConfirm={() => {
                    const n = delPrompt.name
                    setDelPrompt(null)
                    void doDelete(n)
                  }}
                  onCancel={() => setDelPrompt(null)}
                >
                  <div className="mt-2 text-base break-all text-text">{delPrompt.name}</div>
                  <div className="mt-2 text-sm leading-relaxed text-muted">
                    {delPrompt.annotations == null || delPrompt.figures == null
                      ? '关联标注/图表统计失败，删除将连带删除它们'
                      : [
                          delPrompt.annotations > 0
                            ? `${delPrompt.annotations} 处标注`
                            : '',
                          delPrompt.figures > 0
                            ? `${delPrompt.figures} 张图表`
                            : '',
                        ]
                          .filter(Boolean)
                          .join('、')}
                    ，删除后一并移除（文件进系统回收站，可恢复）。
                  </div>
                </ConfirmDialog>
              )
            : null}
        </ModalPresence>
      </Section>
    </div>
  )
}
