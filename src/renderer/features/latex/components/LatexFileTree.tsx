import * as Collapsible from '@radix-ui/react-collapsible'
import * as ContextMenu from '@radix-ui/react-context-menu'
import { Button } from '@renderer/components/ui/Button'
import FileIcon from '@renderer/components/ui/FileIcon'
import { Input } from '@renderer/components/ui/Input'
import ScrollPane from '@renderer/components/ui/ScrollPane'
import FileTree from '@renderer/components/widget/file-tree/FileTree'
import { type FileTreeDirectoryNode, type FileTreeNode } from '@renderer/components/widget/file-tree/types'
import { INTERNAL_DND_TYPE } from '@renderer/features/latex/lib/latexImageDrop'
import { cn } from '@renderer/lib/cn'
import { MENU_PANEL_CLS, MENU_SEPARATOR_CLS, menuItemCls } from '@renderer/styles/menu'
import { getLatexWorkspacePreviewInfo } from '@shared/lib/latexWorkspacePreview'
import { type LatexImportEntry, type LatexWorkspaceEntry } from '@shared/types'
import {
  ChevronDown,
  ChevronRight,
  ClipboardPaste,
  Copy,
  FileCode,
  FilePlus2,
  Folder,
  FolderOpen,
  FolderPlus,
  Link2,
  Pencil,
  Scissors,
  Trash2,
} from 'lucide-react'
import { type KeyboardEvent, type MouseEvent, type DragEvent as ReactDragEvent, useEffect, useMemo, useRef, useState } from 'react'
import toast from 'react-hot-toast'

type MenuTarget = { path: string, directory: boolean } | null
const TREE_ICON_CLASS = 'size-3.5 flex-none'

function Branch({ depth, active, file = false }: { depth: number, active: boolean, file?: boolean }) {
  if (!depth)
    return null
  return (
    <svg
      aria-hidden
      className="pointer-events-none absolute top-0 z-1 h-full fill-none stroke-faint/48 stroke-1"
      style={{ left: depth * 14 }}
      width={file ? 23 : 10}
    >
      <path
        className={active ? 'stroke-accent stroke-[1.5] motion-safe:animate-pb-tree-draw motion-safe:[stroke-dasharray:1]' : undefined}
        d={`M1 7 Q1 14 8 14 H${file ? 23 : 10}`}
        pathLength="1"
      />
      {/* 只匹配直属行，避免外层目录的末项和高亮状态影响嵌套分支。 */}
      {!active && (
        <line
          className="[:has(~[data-route])>svg>&]:stroke-accent [:has(~[data-route])>svg>&]:stroke-[1.5] [:last-child>svg>&]:hidden"
          x1="1"
          x2="1"
          y2="100%"
        />
      )}
      <line className={active ? 'stroke-accent stroke-[1.5]' : '[:not(:last-child)>svg>&]:hidden'} x1="1" x2="1" y2="7" />
      {active && <line className="[:last-child>svg>&]:hidden" x1="1" x2="1" y1="7" y2="100%" />}
    </svg>
  )
}

type InlineEdit
  = | { kind: 'rename', path: string, value: string }
    | { kind: 'create', fileKind: 'file' | 'directory', targetDirectory: string, value: string }

function InlineEditInput({
  value,
  disabled,
  ariaLabel,
  onValueChange,
  onConfirm,
  onCancel,
}: {
  value: string
  disabled: boolean
  ariaLabel: string
  onValueChange: (value: string) => void
  onConfirm: () => void
  onCancel: () => void
}) {
  const inputRef = useRef<HTMLInputElement | null>(null)
  const onCancelRef = useRef(onCancel)
  onCancelRef.current = onCancel
  useEffect(() => {
    const input = inputRef.current
    if (!input)
      return
    input.focus()
    input.select()
    input.scrollIntoView({ block: 'nearest' })
    const frame = requestAnimationFrame(() => {
      const el = inputRef.current
      if (!el)
        return
      if (document.activeElement !== el)
        el.focus()
      el.scrollIntoView({ block: 'nearest' })
    })
    return () => cancelAnimationFrame(frame)
  }, [])
  useEffect(() => {
    const onPointerDown = (event: PointerEvent): void => {
      const row = inputRef.current?.parentElement
      if (event.target instanceof Node && row?.contains(event.target))
        return
      onCancelRef.current()
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    return () => document.removeEventListener('pointerdown', onPointerDown, true)
  }, [])
  return (
    <Input
      ref={inputRef}
      size="inline"
      className="min-w-0 flex-1 text-sm"
      value={value}
      disabled={disabled}
      aria-label={ariaLabel}
      onChange={(event) => {
        onValueChange(event.target.value)
      }}
      onKeyDown={(event) => {
        if (event.key === 'Enter') {
          event.preventDefault()
          event.stopPropagation()
          onConfirm()
        }
        else if (event.key === 'Escape') {
          event.preventDefault()
          event.stopPropagation()
          onCancel()
        }
      }}
    />
  )
}

interface DroppedEntry {
  name: string
  fullPath: string
  isFile: boolean
  isDirectory: boolean
  file?: (success: (file: File) => void, failure: (error: DOMException) => void) => void
  createReader?: () => {
    readEntries: (success: (entries: DroppedEntry[]) => void, failure: (error: DOMException) => void) => void
  }
}

function fileSystemEntryPath(entry: DroppedEntry): string {
  return entry.fullPath.replace(/^\/+/, '')
}

// 落点目录与右键菜单同语义：目录行取自身路径，文件行取父目录。
function rowTargetDirectory(row: { path: string, directory: boolean }): string {
  if (row.directory)
    return row.path
  return row.path.includes('/')
    ? row.path.slice(0, row.path.lastIndexOf('/'))
    : ''
}

async function collectExternalEntries(dataTransfer: DataTransfer): Promise<LatexImportEntry[]> {
  const result: LatexImportEntry[] = []
  type ExternalDropItem
    = | { rootIndex: number, entry: DroppedEntry }
      | { rootIndex: number, file: File }
  const visit = async (entry: DroppedEntry, rootIndex: number): Promise<void> => {
    const relativePath = fileSystemEntryPath(entry)
    if (!relativePath || relativePath.split('/').some(part => part.startsWith('.')))
      return
    if (entry.isDirectory) {
      result.push({ rootIndex, relativePath, kind: 'directory' })
      if (!entry.createReader)
        throw new Error(`无法读取文件夹：${relativePath}`)
      const reader = entry.createReader()
      while (true) {
        const children = await new Promise<DroppedEntry[]>((resolve, reject) => {
          reader.readEntries(resolve, reject)
        })
        if (children.length === 0)
          break
        for (const child of children) await visit(child, rootIndex)
      }
      return
    }
    if (!entry.isFile || !entry.file)
      return
    const file = await new Promise<File>((resolve, reject) => entry.file!(resolve, reject))
    const sourcePath = window.api.pathForFile(file)
    if (!sourcePath)
      throw new Error(`无法读取拖入文件路径：${relativePath}`)
    result.push({
      rootIndex,
      relativePath,
      kind: 'file',
      sourcePath,
    })
  }

  const items = Array.from(dataTransfer.items)
  const roots: ExternalDropItem[] = []
  for (const [rootIndex, item] of items.entries()) {
    if (item.kind !== 'file')
      continue
    const entry = item.webkitGetAsEntry?.() as DroppedEntry | null
    if (entry) {
      roots.push({ rootIndex, entry })
      continue
    }
    const file = item.getAsFile()
    if (file)
      roots.push({ rootIndex, file })
  }

  for (const root of roots) {
    if ('entry' in root) {
      await visit(root.entry, root.rootIndex)
      continue
    }
    const sourcePath = window.api.pathForFile(root.file)
    if (!sourcePath)
      throw new Error(`无法读取拖入文件路径：${root.file.name}`)
    result.push({
      rootIndex: root.rootIndex,
      relativePath: root.file.name,
      kind: 'file',
      sourcePath,
    })
  }
  return result
}

/**
 * @description LaTeX 工作区文件树：显示文件层级并提供基础文件操作菜单。
 */
export default function LatexFileTree({
  paperId,
  workspaceRoot,
  files,
  activeFile,
  clipboardPaths,
  clipboardMode,
  busy,
  onSelect,
  onCreate,
  onRename,
  onCopy,
  onPaste,
  onDelete,
  onMove,
  onImport,
  onReveal,
}: {
  paperId: string
  workspaceRoot: string
  files: LatexWorkspaceEntry[]
  activeFile: string
  clipboardPaths: string[]
  clipboardMode: 'copy' | 'cut' | null
  busy: boolean
  onSelect: (fileName: string) => void
  onCreate: (kind: 'file' | 'directory', targetDirectory: string, name: string) => Promise<boolean>
  onRename: (path: string, newName: string) => Promise<boolean>
  onCopy: (paths: string[], mode: 'copy' | 'cut') => void
  onPaste: (targetDirectory: string) => void
  onDelete: (paths: string[]) => void
  onMove: (sourcePaths: string[], targetDirectory: string) => void
  onImport: (entries: LatexImportEntry[], targetDirectory: string) => void
  onReveal: (entryPath: string) => void
}) {
  const [menuTarget, setMenuTarget] = useState<MenuTarget>(null)
  const [selectedPaths, setSelectedPaths] = useState<string[]>([])
  const [dropTarget, setDropTarget] = useState<string | null>(null)
  const [editing, setEditing] = useState<InlineEdit | null>(null)
  const [renameSubmitting, setRenameSubmitting] = useState(false)
  const treeRootRef = useRef<HTMLDivElement | null>(null)
  const selectedPathsRef = useRef<string[]>([])
  const selectionAnchorRef = useRef('')
  const menuPathsRef = useRef<string[]>([])
  const renameSubmittingRef = useRef(false)
  const tree = useMemo(() => {
    const root: FileTreeDirectoryNode<LatexWorkspaceEntry> = {
      kind: 'directory',
      path: '',
      name: '',
      children: [],
    }
    const directories = new Map<string, FileTreeDirectoryNode<LatexWorkspaceEntry>>([
      ['', root],
    ])

    for (const entry of files) {
      const separator = entry.path.lastIndexOf('/')
      const parentPath = separator >= 0
        ? entry.path.slice(0, separator)
        : ''
      const parent = directories.get(parentPath)
      if (!parent)
        throw new Error(`LaTeX 文件树缺少父目录：${parentPath}`)

      if (entry.directory) {
        const directory: FileTreeDirectoryNode<LatexWorkspaceEntry> = {
          kind: 'directory',
          path: entry.path,
          name: entry.name,
          children: [],
        }
        parent.children.push(directory)
        directories.set(entry.path, directory)
      }
      else {
        const file: FileTreeNode<LatexWorkspaceEntry> = {
          kind: 'file',
          path: entry.path,
          name: entry.name,
          data: entry,
        }
        parent.children.push(file)
      }
    }

    return root.children
  }, [files])

  useEffect(() => {
    const paths = new Set(files.map(entry => entry.path))
    const next = selectedPathsRef.current.filter(path => paths.has(path))
    if (next.length !== selectedPathsRef.current.length) {
      selectedPathsRef.current = next
      setSelectedPaths(next)
    }
  }, [files])

  const setSelection = (paths: string[]): void => {
    const next = [
      ...new Set(paths),
    ]
    selectedPathsRef.current = next
    setSelectedPaths(next)
  }

  const selectEntry = (path: string, event: MouseEvent): void => {
    const current = selectedPathsRef.current
    const isToggle = event.ctrlKey || event.metaKey
    if (event.shiftKey && selectionAnchorRef.current) {
      const visiblePaths = Array.from(
        treeRootRef.current?.querySelectorAll<HTMLElement>('[data-tree-entry]:not([inert] *)') ?? [],
      ).map(row => row.dataset.treePath ?? '')
      const anchorIndex = visiblePaths.indexOf(selectionAnchorRef.current)
      const targetIndex = visiblePaths.indexOf(path)
      if (anchorIndex >= 0 && targetIndex >= 0) {
        const range = visiblePaths.slice(
          Math.min(anchorIndex, targetIndex),
          Math.max(anchorIndex, targetIndex) + 1,
        )
        setSelection(
          isToggle
            ? [
                ...current,
                ...range,
              ]
            : range,
        )
        return
      }
    }
    if (isToggle) {
      setSelection(current.includes(path)
        ? current.filter(currentPath => currentPath !== path)
        : [...current, path])
    }
    else {
      setSelection([path])
    }
    selectionAnchorRef.current = path
  }

  const onContextMenuCapture = (event: MouseEvent<HTMLDivElement>): void => {
    const row = (event.target as HTMLElement).closest<HTMLElement>('[data-tree-entry]')
    if (!row) {
      setMenuTarget(null)
      menuPathsRef.current = []
      return
    }
    const path = row.dataset.treePath ?? ''
    if (!selectedPathsRef.current.includes(path)) {
      setSelection([path])
      selectionAnchorRef.current = path
      menuPathsRef.current = [path]
    }
    else {
      menuPathsRef.current = selectedPathsRef.current
    }
    setMenuTarget({ path, directory: row.dataset.treeDirectory === 'true' })
  }

  const copyFilePath = async (path: string, absolute: boolean): Promise<void> => {
    const value = absolute
      ? files.find(entry => entry.path === path)?.absolutePath
      : path
    if (!value) {
      toast.error('无法获取文件地址')
      return
    }
    try {
      await navigator.clipboard.writeText(value)
    }
    catch (error) {
      const message = error instanceof Error
        ? error.message
        : String(error)
      toast.error(`复制路径失败：${message}`)
    }
  }

  const editFocusFromMenuRef = useRef(false)

  const startRename = (path: string): void => {
    editFocusFromMenuRef.current = true
    setEditing({
      kind: 'rename',
      path,
      value: path.slice(path.lastIndexOf('/') + 1),
    })
  }

  const startCreate = (fileKind: 'file' | 'directory', targetDirectory: string): void => {
    editFocusFromMenuRef.current = true
    setEditing({
      kind: 'create',
      fileKind,
      targetDirectory,
      value: fileKind === 'file'
        ? 'new.tex'
        : '新建文件夹',
    })
  }

  const cancelRename = (): void => {
    if (renameSubmittingRef.current)
      return
    setEditing(null)
  }

  const submitEdit = async (): Promise<void> => {
    const target = editing
    if (!target || busy || renameSubmittingRef.current)
      return
    const name = target.value.trim()
    if (!name) {
      toast.error('名称不能为空')
      return
    }
    if (target.kind === 'rename' && name === target.path.slice(target.path.lastIndexOf('/') + 1)) {
      setEditing(null)
      return
    }

    renameSubmittingRef.current = true
    setRenameSubmitting(true)
    try {
      const success = target.kind === 'rename'
        ? await onRename(target.path, name)
        : await onCreate(target.fileKind, target.targetDirectory, name)
      if (success)
        setEditing(null)
    }
    catch (error) {
      const action = target.kind === 'rename'
        ? '重命名'
        : '创建'
      toast.error(`${action}失败：${String((error as Error)?.message ?? error)}`)
    }
    finally {
      renameSubmittingRef.current = false
      setRenameSubmitting(false)
    }
  }

  const renderCreateInput = (depth: number) => {
    if (editing?.kind !== 'create')
      return null
    return (
      <div
        className="flex h-7 w-full items-center gap-1.5 truncate pr-2 text-sm"
        style={{ paddingLeft: 8 + depth * 14 }}
      >
        <span className={TREE_ICON_CLASS} />
        {editing.fileKind === 'directory'
          ? (
              <Folder className={TREE_ICON_CLASS} />
            )
          : (
              <FileIcon fileName={editing.value} className={TREE_ICON_CLASS} />
            )}
        <InlineEditInput
          value={editing.value}
          disabled={busy || renameSubmitting}
          ariaLabel={editing.fileKind === 'file'
            ? '新建文件'
            : '新建文件夹'}
          onValueChange={(value) => {
            setEditing({ ...editing, value })
          }}
          onConfirm={() => {
            void submitEdit()
          }}
          onCancel={cancelRename}
        />
      </div>
    )
  }

  const targetDirectory = menuTarget
    ? rowTargetDirectory(menuTarget)
    : ''

  const selectedEntry = selectedPaths.length === 1
    ? files.find(entry => entry.path === selectedPaths[0])
    : undefined

  const onTreeKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    const target = event.target
    if (target instanceof HTMLElement && target.closest('input, textarea, [contenteditable="true"]'))
      return
    const paths = selectedPathsRef.current
    const control = event.ctrlKey || event.metaKey
    if (control && event.key.toLowerCase() === 'a') {
      event.preventDefault()
      setSelection(files.map(entry => entry.path))
      return
    }
    if (control && (event.key.toLowerCase() === 'c' || event.key.toLowerCase() === 'x')) {
      if (paths.length === 0)
        return
      event.preventDefault()
      onCopy(paths, event.key.toLowerCase() === 'x'
        ? 'cut'
        : 'copy')
      return
    }
    if (control && event.key.toLowerCase() === 'v') {
      if (selectedEntry?.directory) {
        event.preventDefault()
        onPaste(selectedEntry.path)
      }
      else if (clipboardPaths.length > 0) {
        event.preventDefault()
        toast.error('请先选择一个目标文件夹，再粘贴条目')
      }
      return
    }
    if (event.key === 'Delete' && paths.length > 0) {
      event.preventDefault()
      onDelete(paths)
      return
    }
    if (event.key === 'F2' && selectedEntry) {
      event.preventDefault()
      startRename(selectedEntry.path)
      return
    }
    if (event.key === 'Enter' && selectedEntry) {
      event.preventDefault()
      if (selectedEntry.directory) {
        const row = Array.from(
          treeRootRef.current?.querySelectorAll<HTMLElement>('[data-tree-entry]:not([inert] *)') ?? [],
        ).find(candidate => candidate.dataset.treePath === selectedEntry.path)
        row?.querySelector<HTMLElement>('[data-tree-toggle]')?.click()
      }
      else {
        const previewable = getLatexWorkspacePreviewInfo(selectedEntry.path) !== null
        if (selectedEntry.editable || previewable)
          onSelect(selectedEntry.path)
      }
      return
    }
    if (event.key === 'Escape' && paths.length > 0) {
      event.preventDefault()
      setSelection([])
    }
  }

  const directoryForTarget = (target: EventTarget | null): string => {
    const row = target instanceof HTMLElement
      ? target.closest<HTMLElement>('[data-tree-entry]')
      : null
    if (!row)
      return ''
    return rowTargetDirectory({
      path: row.dataset.treePath ?? '',
      directory: row.dataset.treeDirectory === 'true',
    })
  }

  const onDragStart = (event: ReactDragEvent, path: string): void => {
    if (busy || !event.dataTransfer) {
      event.preventDefault()
      return
    }
    const paths = selectedPathsRef.current.includes(path)
      ? selectedPathsRef.current
      : [path]
    if (!selectedPathsRef.current.includes(path)) {
      setSelection(paths)
      selectionAnchorRef.current = path
    }
    event.dataTransfer.effectAllowed = 'copyMove'
    event.dataTransfer.setData(
      INTERNAL_DND_TYPE,
      JSON.stringify({
        paperId,
        workspaceRoot,
        paths,
      }),
    )
  }

  const onDragOverCapture = (event: ReactDragEvent<HTMLDivElement>): void => {
    const types = Array.from(event.dataTransfer.types)
    if (!types.includes(INTERNAL_DND_TYPE) && !types.includes('Files'))
      return
    event.preventDefault()
    event.stopPropagation()
    if (busy) {
      event.dataTransfer.dropEffect = 'none'
      setDropTarget(null)
      return
    }
    const target = directoryForTarget(event.target)
    event.dataTransfer.dropEffect = types.includes(INTERNAL_DND_TYPE)
      ? 'move'
      : 'copy'
    setDropTarget(target)
  }

  const onDragEnterCapture = (event: ReactDragEvent<HTMLDivElement>): void => {
    const types = Array.from(event.dataTransfer.types)
    if (!types.includes(INTERNAL_DND_TYPE) && !types.includes('Files'))
      return
    event.preventDefault()
    event.stopPropagation()
  }

  const onDropCapture = (event: ReactDragEvent<HTMLDivElement>): void => {
    const types = Array.from(event.dataTransfer.types)
    if (!types.includes(INTERNAL_DND_TYPE) && !types.includes('Files'))
      return
    event.preventDefault()
    event.stopPropagation()
    const target = directoryForTarget(event.target)
    setDropTarget(null)
    if (busy) {
      toast.error('文件操作进行中，请稍后再试')
      return
    }
    const internal = event.dataTransfer.getData(INTERNAL_DND_TYPE)
    if (internal) {
      try {
        const payload = JSON.parse(internal) as {
          paperId?: string
          workspaceRoot?: string
          paths?: unknown
        }
        if (
          payload.paperId === paperId
          && payload.workspaceRoot === workspaceRoot
          && Array.isArray(payload.paths)
          && payload.paths.length > 0
          && payload.paths.every(path => typeof path === 'string')
        ) {
          onMove(payload.paths, target)
        }
      }
      catch {
        toast.error('无法读取拖动的 LaTeX 条目')
      }
      return
    }
    void collectExternalEntries(event.dataTransfer)
      .then((entries) => {
        if (entries.length === 0) {
          toast.error('没有读取到可导入的文件或文件夹')
          return
        }
        onImport(entries, target)
      })
      .catch(error => toast.error(`无法读取拖入内容：${String((error as Error)?.message ?? error)}`))
  }

  const onDragLeave = (event: ReactDragEvent<HTMLDivElement>): void => {
    if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))
      return
    event.stopPropagation()
    setDropTarget(null)
  }

  return (
    <ContextMenu.Root>
      <ScrollPane className="size-full min-h-0" viewportClassName="[&>div]:min-h-full [&>div]:grid! [&>div]:grid-cols-[minmax(0,1fr)]">
        <ContextMenu.Trigger asChild>
          <div
            ref={treeRootRef}
            tabIndex={0}
            aria-label="LaTeX 工作区文件树"
            className={cn(
              'min-w-0 py-2 outline-none focus-visible:outline-1 focus-visible:-outline-offset-1 focus-visible:outline-accent',
              dropTarget === '' && 'outline-1 -outline-offset-1 outline-accent',
            )}
            onContextMenuCapture={onContextMenuCapture}
            onKeyDown={onTreeKeyDown}
            onDragEnterCapture={onDragEnterCapture}
            onDragOverCapture={onDragOverCapture}
            onDropCapture={onDropCapture}
            onDragLeave={onDragLeave}
          >
            {tree.length === 0
              ? (
                  editing?.kind === 'create' && editing.targetDirectory === ''
                    ? null
                    : (
                        <div className="px-3 py-4 text-sm text-faint">文件夹为空</div>
                      )
                )
              : (
                  <FileTree
                    deferChildren
                    nodes={tree}
                    revealPath={editing?.kind === 'create'
                      ? editing.targetDirectory
                      : undefined}
                    renderDirectory={({ node, depth, collapsed, toggle, children }) => {
                      const FolderIcon = collapsed ? Folder : FolderOpen
                      const onRoute = activeFile.startsWith(`${node.path}/`)
                      return (
                        <Collapsible.Root
                          open={!collapsed}
                          data-tree-entry
                          data-tree-path={node.path}
                          data-tree-directory="true"
                          data-route={onRoute || undefined}
                          className="relative"
                        >
                          <Branch depth={depth} active={onRoute} />
                          {editing?.kind === 'rename' && editing.path === node.path
                            ? (
                                <div
                                  className="flex h-7 w-full items-center gap-1.5 truncate pr-2 text-sm"
                                  style={{ paddingLeft: 8 + depth * 14 }}
                                >
                                  {collapsed
                                    ? <ChevronRight className={TREE_ICON_CLASS} />
                                    : <ChevronDown className={TREE_ICON_CLASS} />}
                                  <FolderIcon className={TREE_ICON_CLASS} />
                                  <InlineEditInput
                                    value={editing.value}
                                    disabled={busy || renameSubmitting}
                                    ariaLabel="重命名"
                                    onValueChange={(value) => {
                                      setEditing({ ...editing, value })
                                    }}
                                    onConfirm={() => {
                                      void submitEdit()
                                    }}
                                    onCancel={cancelRename}
                                  />
                                </div>
                              )
                            : (
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="sm"
                                  draggable={!busy}
                                  aria-expanded={!collapsed}
                                  aria-pressed={selectedPaths.includes(node.path)}
                                  title={node.path}
                                  onClick={(event) => {
                                  // 连续点击的后续事件不重复展开，文件行也按此规则避免重复打开。
                                    if (event.detail > 1)
                                      return
                                    selectEntry(node.path, event)
                                    if (!event.ctrlKey && !event.metaKey && !event.shiftKey)
                                      toggle()
                                  }}
                                  onDragStart={event => onDragStart(event, node.path)}
                                  className={cn(
                                    'flex w-full justify-start gap-1.5 truncate rounded-none px-0 pr-2 text-left',
                                    selectedPaths.includes(node.path) && 'bg-selected text-text',
                                    collapsed && onRoute && 'font-medium text-accent',
                                    clipboardMode === 'cut' && clipboardPaths.includes(node.path) && 'opacity-50',
                                    dropTarget === node.path && 'bg-accent/15 outline-1 -outline-offset-1 outline-accent',
                                  )}
                                  style={{ paddingLeft: 8 + depth * 14 }}
                                >
                                  <span
                                    data-tree-toggle
                                    className={cn(TREE_ICON_CLASS, 'flex items-center justify-center')}
                                    onClick={(event) => {
                                      event.stopPropagation()
                                      if (event.detail > 1)
                                        return
                                      selectEntry(node.path, event)
                                      if (!event.ctrlKey && !event.metaKey && !event.shiftKey)
                                        toggle()
                                    }}
                                  >
                                    <ChevronRight className={cn(TREE_ICON_CLASS, 'motion-safe:transition-transform', !collapsed && 'rotate-90')} />
                                  </span>
                                  <FolderIcon className={TREE_ICON_CLASS} />
                                  <span className="truncate">{node.name}</span>
                                </Button>
                              )}
                          <Collapsible.Content
                            className="overflow-hidden motion-safe:data-[state=closed]:animate-pb-tree-close motion-safe:data-[state=open]:animate-pb-tree-open"
                            inert={collapsed}
                          >
                            {children}
                          </Collapsible.Content>
                          {editing?.kind === 'create' && editing.targetDirectory === node.path
                            ? renderCreateInput(depth + 1)
                            : null}
                        </Collapsible.Root>
                      )
                    }}
                    renderFile={({ node, depth }) => {
                      const entry = node.data
                      const previewable = getLatexWorkspacePreviewInfo(entry.path) !== null
                      const openable = entry.editable || previewable
                      return (
                        <div
                          data-tree-entry
                          data-tree-path={entry.path}
                          data-tree-directory="false"
                          data-route={activeFile === entry.path || undefined}
                          className="relative"
                          draggable={!busy && !(editing?.kind === 'rename' && editing.path === entry.path)}
                          onDragStart={event => onDragStart(event, entry.path)}
                        >
                          <Branch depth={depth} active={activeFile === entry.path} file />
                          {editing?.kind === 'rename' && editing.path === entry.path
                            ? (
                                <div
                                  className={cn(
                                    'flex h-7 w-full items-center gap-1.5 truncate pr-2 text-sm',
                                    activeFile === entry.path
                                      ? 'bg-selected text-text'
                                      : 'text-muted',
                                  )}
                                  style={{ paddingLeft: 8 + depth * 14 }}
                                >
                                  <span className={TREE_ICON_CLASS} />
                                  <FileIcon fileName={entry.name} className={TREE_ICON_CLASS} />
                                  <InlineEditInput
                                    value={editing.value}
                                    disabled={busy || renameSubmitting}
                                    ariaLabel="重命名"
                                    onValueChange={(value) => {
                                      setEditing({ ...editing, value })
                                    }}
                                    onConfirm={() => {
                                      void submitEdit()
                                    }}
                                    onCancel={cancelRename}
                                  />
                                </div>
                              )
                            : (
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="sm"
                                  aria-disabled={!openable}
                                  aria-current={activeFile === entry.path
                                    ? 'page'
                                    : undefined}
                                  aria-pressed={selectedPaths.includes(entry.path)}
                                  title={openable
                                    ? entry.path
                                    : `${entry.path}（仅查看文件名）`}
                                  onClick={(event) => {
                                    if (event.detail > 1)
                                      return
                                    selectEntry(entry.path, event)
                                    if (
                                      openable
                                      && !event.ctrlKey
                                      && !event.metaKey
                                      && !event.shiftKey
                                    ) {
                                      onSelect(entry.path)
                                    }
                                  }}
                                  className={cn(
                                    'flex w-full justify-start gap-1.5 truncate rounded-none px-0 pr-2 text-left',
                                    !openable && 'cursor-default opacity-55',
                                    selectedPaths.includes(entry.path) && 'bg-selected text-text',
                                    !selectedPaths.includes(entry.path) && activeFile === entry.path && 'bg-selected/50',
                                    activeFile === entry.path && 'font-medium text-accent',
                                    clipboardMode === 'cut' && clipboardPaths.includes(entry.path) && 'opacity-50',
                                  )}
                                  style={{ paddingLeft: 8 + depth * 14 }}
                                >
                                  <span className={TREE_ICON_CLASS} />
                                  <FileIcon fileName={entry.name} className={TREE_ICON_CLASS} />
                                  <span className="truncate">{entry.name}</span>
                                </Button>
                              )}
                        </div>
                      )
                    }}
                  />
                )}
            {editing?.kind === 'create' && editing.targetDirectory === ''
              ? renderCreateInput(0)
              : null}
          </div>
        </ContextMenu.Trigger>
      </ScrollPane>
      <ContextMenu.Portal>
        <ContextMenu.Content
          className={MENU_PANEL_CLS}
          onCloseAutoFocus={(event) => {
            if (editFocusFromMenuRef.current) {
              event.preventDefault()
              editFocusFromMenuRef.current = false
            }
          }}
        >
          <ContextMenu.Item className={menuItemCls(false)} onSelect={() => startCreate('file', targetDirectory)}>
            <FilePlus2 size={14} />
            新建文件
          </ContextMenu.Item>
          <ContextMenu.Item className={menuItemCls(false)} onSelect={() => startCreate('directory', targetDirectory)}>
            <FolderPlus size={14} />
            新建文件夹
          </ContextMenu.Item>
          <ContextMenu.Separator className={MENU_SEPARATOR_CLS} />
          <ContextMenu.Item className={menuItemCls(false)} onSelect={() => onReveal(menuTarget?.path ?? '')}>
            <FolderOpen size={14} />
            资源管理器打开
          </ContextMenu.Item>
          {menuTarget && !menuTarget.directory && menuPathsRef.current.length === 1 && (
            <>
              <ContextMenu.Item className={menuItemCls(false)} onSelect={() => void copyFilePath(menuTarget.path, true)}>
                <Link2 size={14} />
                复制文件地址
              </ContextMenu.Item>
              <ContextMenu.Item className={menuItemCls(false)} onSelect={() => void copyFilePath(menuTarget.path, false)}>
                <FileCode size={14} />
                复制相对路径
              </ContextMenu.Item>
            </>
          )}
          {menuTarget
            ? (
                <>
                  <ContextMenu.Separator className={MENU_SEPARATOR_CLS} />
                  {menuPathsRef.current.length === 1
                    ? (
                        <ContextMenu.Item className={menuItemCls(false)} onSelect={() => startRename(menuTarget.path)}>
                          <Pencil size={14} />
                          重命名
                        </ContextMenu.Item>
                      )
                    : null}
                  <ContextMenu.Item className={menuItemCls(false)} onSelect={() => onCopy(menuPathsRef.current, 'copy')}>
                    <Copy size={14} />
                    {menuPathsRef.current.length > 1
                      ? `复制 ${menuPathsRef.current.length} 项`
                      : '复制'}
                  </ContextMenu.Item>
                  <ContextMenu.Item className={menuItemCls(false)} onSelect={() => onCopy(menuPathsRef.current, 'cut')}>
                    <Scissors size={14} />
                    {menuPathsRef.current.length > 1
                      ? `剪切 ${menuPathsRef.current.length} 项`
                      : '剪切'}
                  </ContextMenu.Item>
                </>
              )
            : null}
          {clipboardPaths.length > 0
            ? (
                <ContextMenu.Item className={menuItemCls(false)} onSelect={() => onPaste(targetDirectory)}>
                  <ClipboardPaste size={14} />
                  {clipboardMode === 'cut'
                    ? '移动到此处'
                    : '粘贴'}
                </ContextMenu.Item>
              )
            : null}
          {menuTarget
            ? (
                <>
                  <ContextMenu.Separator className={MENU_SEPARATOR_CLS} />
                  <ContextMenu.Item
                    className={cn(menuItemCls(false), 'text-danger-text data-highlighted:text-danger-text')}
                    onSelect={() => onDelete(menuPathsRef.current)}
                  >
                    <Trash2 size={14} />
                    {menuPathsRef.current.length > 1
                      ? `删除 ${menuPathsRef.current.length} 项`
                      : '删除'}
                  </ContextMenu.Item>
                </>
              )
            : null}
        </ContextMenu.Content>
      </ContextMenu.Portal>
    </ContextMenu.Root>
  )
}
