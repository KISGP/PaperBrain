import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@radix-ui/react-collapsible'
import * as DropdownMenu from '@radix-ui/react-dropdown-menu'
import { TitlebarControlsSlot } from '@renderer/app/components/TitlebarControls'
import { Button } from '@renderer/components/ui/Button'
import { Input } from '@renderer/components/ui/Input'
import ModalShell, { ModalPresence } from '@renderer/components/ui/ModalShell'
import ScrollPane from '@renderer/components/ui/ScrollPane'
import { SearchField } from '@renderer/components/ui/SearchField'
import Tabs from '@renderer/components/ui/Tabs'
import ConfirmDialog from '@renderer/components/widget/ConfirmDialog'
import { DialogFooter } from '@renderer/components/widget/DialogFooter'
import { VirtualRows } from '@renderer/components/widget/VirtualRows'
import { CloudDocActionsMenu, CloudDocsToolbar } from '@renderer/features/cloud-docs/components/CloudDocsActions'
import { CLOUD_DOCS_BODY_CLS, CLOUD_DOCS_FOCUS_CLS, CLOUD_DOCS_LIST_CLS, CLOUD_DOCS_ROW_BUTTON_CLS, CLOUD_DOCS_ROW_CLS } from '@renderer/features/cloud-docs/components/layout'
import FeishuFolderPicker from '@renderer/features/cloud-docs/feishu/FeishuFolderPicker'
import FeishuWiki from '@renderer/features/cloud-docs/feishu/FeishuWiki'
import InfiniteListStates from '@renderer/features/cloud-docs/InfiniteListStates'
import { cloudDocsQueryKeys } from '@renderer/features/cloud-docs/queryKeys'
import { useQueryErrorToast } from '@renderer/features/cloud-docs/useQueryErrorToast'
import { cn } from '@renderer/lib/cn'
import { FeishuDocs as skin } from '@renderer/themes/parts/cloudDocs'
import { MENU_PANEL_CLS, menuItemCls } from '@renderer/themes/shared/menu'
import { OVERLAY_Z } from '@renderer/themes/shared/overlayZ'
import Surface from '@renderer/themes/Surface'
import { type FeishuFile, type FeishuFileAction, isFeishuMovableFileType } from '@shared/cloudDocs/feishu'
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ChevronDown, ChevronRight, Copy, ExternalLink, FileText, Folder, FolderInput, FolderOpen, FolderPlus, Pencil, Plus, RefreshCw, Search, Trash2, Upload, X } from 'lucide-react'
import { type DOMAttributes, type DragEvent, useRef, useState } from 'react'
import toast from 'react-hot-toast'

/**
 * @description 文件操作菜单提供的动作。
 */
type FileActionName = 'rename' | 'copy' | 'move' | 'delete'

/**
 * @description 同一棵云空间文件树共享的拖动交互。
 */
interface FeishuTreeDrag {
  sourceToken?: string
  targetKey?: string
  start: (event: DragEvent<HTMLElement>, file: FeishuFile, parent?: string) => void
  end: () => void
  dropProps: (path: FeishuFile[]) => Pick<DOMAttributes<HTMLElement>, 'onDragOver' | 'onDragLeave' | 'onDrop'>
}

const FEISHU_TREE_DRAG_TYPE = 'application/x-paperbrain-feishu-entry'
const DROP_HIGHLIGHT = skin.DROPHIGHLIGHT

function displayName(file: FeishuFile): string {
  if (file.name.trim())
    return file.name.trim()
  if (file.type === 'folder')
    return '未命名文件夹'
  return '未命名文档'
}

async function loadFolderPage(folder: string | undefined, pageParam: string | undefined) {
  return window.api.feishuList(folder, pageParam)
}

interface TreeProps {
  expansion: { tokens: Set<string>, toggle: (token: string, open: boolean) => void }
  file: FeishuFile
  path: FeishuFile[]
  selectedPath: FeishuFile[]
  busy: boolean
  drag?: FeishuTreeDrag
  onSelectFolder: (path: FeishuFile[]) => void
  onOpenDocument: (file: FeishuFile) => void
  onAction: (file: FeishuFile, action: FileActionName) => void
}

function FolderChildren(props: TreeProps) {
  const { file, path, expansion, drag } = props
  const children = useInfiniteQuery({
    queryKey: cloudDocsQueryKeys.feishu.folder(file.token),
    queryFn: ({ pageParam }) => loadFolderPage(file.token, pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: last => last.nextPage,
    retry: false,
  })
  const childFiles = (children.data?.pages.flatMap(page => page.files) ?? [])
    .filter(item => item.type !== 'bitable')

  useQueryErrorToast(children)

  return (
    <ul className={skin.ul}>
      <InfiniteListStates
        query={children}
        hasItems={childFiles.length > 0}
        loadingText="正在读取文件夹…"
        emptyText="此文件夹为空"
        as="li"
      >
        <VirtualRows items={childFiles} rowHeight={34} keep={child => expansion.tokens.has(child.token) || drag?.sourceToken === child.token}>
          {item => (
            <FeishuTreeItem key={item.token} {...props} file={item} path={[...path, file]} />
          )}
        </VirtualRows>
      </InfiniteListStates>
    </ul>
  )
}

function FeishuTreeItem(props: TreeProps) {
  const {
    expansion,
    file,
    path,
    selectedPath,
    busy,
    drag,
    onSelectFolder,
    onOpenDocument,
    onAction,
  } = props
  const isFolder = file.type === 'folder'
  const canOpen = file.type === 'doc' || file.type === 'docx'
  const canMove = isFeishuMovableFileType(file.type)
  const canDrag = Boolean(drag) && canMove && !busy
  const selected = isFolder && selectedPath.at(-1)?.token === file.token
  const dropHighlighted = isFolder && drag?.targetKey === file.token
  const expanded = expansion.tokens.has(file.token)

  function startAction(action: FileActionName) {
    onAction(file, action)
  }

  const name = displayName(file)
  const row = (
    <div
      className={cn(
        CLOUD_DOCS_ROW_CLS,
        selected && skin.divBgSelected,
        dropHighlighted && cn(DROP_HIGHLIGHT, skin.action),
        drag?.sourceToken === file.token && skin.container,
      )}
      {...(isFolder
        ? drag?.dropProps([...path, file])
        : undefined)}
    >
      <div
        className="flex min-w-0 flex-1 items-center"
        draggable={canDrag}
        onDragStart={canDrag
          ? event => drag?.start(event, file, path.at(-1)?.token)
          : undefined}
        onDragEnd={drag?.end}
      >
        {isFolder
          ? (
              <CollapsibleTrigger asChild>
                <Button
                  variant="ghost"
                  size="sm"
                  className={CLOUD_DOCS_ROW_BUTTON_CLS}
                  aria-current={selected
                    ? 'location'
                    : undefined}
                >
                  <ChevronRight className={skin.ChevronRight} />
                  <Folder className={skin.Folder} />
                  <span className={cn('min-w-0 flex-1 text-left', skin.label)} title={name}>{name}</span>
                </Button>
              </CollapsibleTrigger>
            )
          : (
              <Button
                variant="ghost"
                size="sm"
                className={CLOUD_DOCS_ROW_BUTTON_CLS}
                disabled={busy || !canOpen}
                aria-label={canOpen
                  ? undefined
                  : `${name}，暂不支持在阅读器中打开`}
                onClick={() => onOpenDocument(file)}
              >
                <span aria-hidden="true" className={cn('shrink-0', skin.label2)} />
                <FileText className={skin.FileText} />
                <span className={cn('min-w-0 flex-1 text-left', skin.label)} title={name}>{name}</span>
                {!canOpen
                  ? <span className={cn('shrink-0', skin.secondary)}>暂不支持打开</span>
                  : null}
              </Button>
            )}
      </div>
      <CloudDocActionsMenu name={name} disabled={busy}>
        <DropdownMenu.Item className={menuItemCls(false)} onSelect={() => startAction('rename')}>
          <Pencil className={skin.Pencil} />
          重命名
        </DropdownMenu.Item>
        {!isFolder
          ? (
              <DropdownMenu.Item className={menuItemCls(false)} onSelect={() => startAction('copy')}>
                <Copy className={skin.Copy} />
                复制
              </DropdownMenu.Item>
            )
          : null}
        {canMove
          ? (
              <DropdownMenu.Item className={menuItemCls(false)} onSelect={() => startAction('move')}>
                <FolderInput className={skin.FolderInput} />
                移动
              </DropdownMenu.Item>
            )
          : null}
        <DropdownMenu.Item className={cn(menuItemCls(false), skin.DropdownMenuItem)} onSelect={() => startAction('delete')}>
          <Trash2 className={skin.Trash2} />
          删除
        </DropdownMenu.Item>
      </CloudDocActionsMenu>
    </div>
  )

  return (
    <li className="list-none">
      {isFolder
        ? (
            <Collapsible
              open={expanded}
              disabled={busy}
              onOpenChange={(open) => {
                expansion.toggle(file.token, open)
                if (open)
                  onSelectFolder([...path, file])
                else if (selectedPath.some(item => item.token === file.token))
                  onSelectFolder(path)
              }}
            >
              {row}
              <CollapsibleContent>
                {expanded
                  ? <FolderChildren {...props} />
                  : null}
              </CollapsibleContent>
            </Collapsible>
          )
        : row}
    </li>
  )
}

/**
 * @description 提供飞书云空间文件树与知识库浏览入口。
 */
export default function FeishuDocs({ openSettings }: { openSettings: () => void }) {
  const client = useQueryClient()
  const status = useQuery({
    queryKey: cloudDocsQueryKeys.feishu.status,
    queryFn: () => window.api.feishuStatus(),
    retry: false,
  })
  const [tokens, setTokens] = useState(() => new Set<string>())
  const expansion = {
    tokens,
    toggle(token: string, open: boolean) {
      setTokens((before) => {
        const next = new Set(before)
        if (open)
          next.add(token)
        else
          next.delete(token)
        return next
      })
    },
  }
  const [path, setPath] = useState<FeishuFile[]>([])
  const [section, setSection] = useState<'docs' | 'wiki'>('docs')
  const [searchText, setSearchText] = useState('')
  const [searchQuery, setSearchQuery] = useState('')
  const [folderName, setFolderName] = useState('')
  const [showFolderForm, setShowFolderForm] = useState(false)
  const [fileAction, setFileAction] = useState<{ file: FeishuFile, action: FileActionName } | null>(null)
  const [actionName, setActionName] = useState('')
  const [destinationFolder, setDestinationFolder] = useState<string>()
  const [destinationChosen, setDestinationChosen] = useState(false)
  const [pickingFolder, setPickingFolder] = useState(false)
  const [dragSourceToken, setDragSourceToken] = useState<string>()
  const [dropTargetKey, setDropTargetKey] = useState<string>()
  const dragSourceRef = useRef<{ file: FeishuFile, parent?: string } | null>(null)
  const searchInputRef = useRef<HTMLInputElement>(null)
  const folderInputRef = useRef<HTMLInputElement>(null)
  const focusFolderInputRef = useRef(false)
  const markdownInputRef = useRef<HTMLInputElement>(null)
  const folder = path.at(-1)?.token
  const rootList = useInfiniteQuery({
    queryKey: cloudDocsQueryKeys.feishu.folder(),
    queryFn: ({ pageParam }) => loadFolderPage(undefined, pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: last => last.nextPage,
    enabled: Boolean(status.data),
    retry: false,
  })
  const search = useQuery({
    queryKey: cloudDocsQueryKeys.feishu.search(searchQuery),
    queryFn: () => window.api.feishuSearch(searchQuery),
    enabled: Boolean(status.data) && Boolean(searchQuery),
    retry: false,
  })
  const openDocument = useMutation({
    mutationFn: (file: FeishuFile) => {
      if (file.type === 'doc' || file.type === 'docx')
        return window.api.feishuOpenEditor(file.token, displayName(file), file.type)
      throw new Error('请选择飞书文档。')
    },
    onError: error => toast.error(error.message),
  })
  const create = useMutation({
    mutationFn: () => window.api.feishuCreate('无标题文档', folder),
    onSuccess: (file) => {
      void client.invalidateQueries({
        queryKey: cloudDocsQueryKeys.feishu.documents,
      })
      openDocument.mutate(file)
    },
    onError: error => toast.error(error.message),
  })
  const createFolder = useMutation({
    mutationFn: (name: string) => window.api.feishuCreateFolder(name, folder),
    onSuccess: () => {
      setFolderName('')
      setShowFolderForm(false)
      void client.invalidateQueries({
        queryKey: cloudDocsQueryKeys.feishu.documents,
      })
      toast.success('文件夹已创建。')
    },
    onError: error => toast.error(error.message),
  })
  const importMarkdown = useMutation({
    mutationFn: async (file: File) => {
      const title = file.name.replace(/\.md$/i, '').trim() || 'Markdown 导入文档'
      return window.api.feishuImportMarkdown(title, await file.text(), folder)
    },
    onSuccess: (file) => {
      void client.invalidateQueries({
        queryKey: cloudDocsQueryKeys.feishu.documents,
      })
      openDocument.mutate(file)
    },
    onError: error => toast.error(error.message),
  })
  const manage = useMutation({
    mutationFn: ({ file, input }: { file: FeishuFile, input: FeishuFileAction }) =>
      window.api.feishuFileAction(file.token, file.type, input),
    onSuccess: (result, { file, input }) => {
      setFileAction(null)
      setDestinationChosen(false)
      const movedIndex = input.action === 'move'
        ? path.findIndex(item => item.token === file.token)
        : -1
      if (movedIndex >= 0) {
        setPath(path.slice(0, movedIndex))
        setShowFolderForm(false)
      }
      void client.invalidateQueries({
        queryKey: cloudDocsQueryKeys.feishu.documents,
      })
      if (!result.pending)
        setDestinationFolder(undefined)
      toast(result.pending ? '操作已提交，飞书正在后台处理。' : '文件操作已完成。')
    },
    onError: error => toast.error(error.message),
  })
  useQueryErrorToast(status)
  useQueryErrorToast(rootList)
  useQueryErrorToast(search)
  const files = (searchQuery
    ? search.data?.files ?? []
    : rootList.data?.pages.flatMap(page => page.files) ?? [])
    .filter(file => file.type !== 'bitable')
  const treeBusy = create.isPending || createFolder.isPending || importMarkdown.isPending || openDocument.isPending || manage.isPending

  function clearTreeDrag() {
    dragSourceRef.current = null
    setDragSourceToken(undefined)
    setDropTargetKey(undefined)
  }

  const treeDrag: FeishuTreeDrag = {
    sourceToken: dragSourceToken,
    targetKey: dropTargetKey,
    start(event, file, parent) {
      event.dataTransfer.effectAllowed = 'move'
      event.dataTransfer.setData(FEISHU_TREE_DRAG_TYPE, 'move')
      dragSourceRef.current = { file, parent }
      setDragSourceToken(file.token)
    },
    end: clearTreeDrag,
    dropProps(targetPath) {
      const targetFolder = targetPath.at(-1)?.token
      const targetKey = targetFolder ?? ''
      const canDrop = (source: NonNullable<typeof dragSourceRef.current>) =>
        !treeBusy && source.parent !== targetFolder && !targetPath.some(item => item.token === source.file.token)

      return {
        onDragOver(event) {
          const source = dragSourceRef.current
          if (!source || !event.dataTransfer.types.includes(FEISHU_TREE_DRAG_TYPE))
            return
          if (canDrop(source)) {
            event.preventDefault()
            event.dataTransfer.dropEffect = 'move'
            setDropTargetKey(targetKey)
          }
          else {
            event.dataTransfer.dropEffect = 'none'
            setDropTargetKey(undefined)
          }
        },
        onDragLeave(event) {
          if (!(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))) {
            setDropTargetKey(current => current === targetKey
              ? undefined
              : current)
          }
        },
        onDrop(event) {
          const source = dragSourceRef.current
          if (!source || !event.dataTransfer.types.includes(FEISHU_TREE_DRAG_TYPE))
            return
          event.preventDefault()
          clearTreeDrag()
          if (canDrop(source)) {
            manage.mutate({
              file: source.file,
              input: { action: 'move', folder: targetFolder },
            })
          }
        },
      }
    },
  }

  return (
    <section className={cn('flex h-full flex-col', skin.sectionBgPanel)} aria-label="飞书云文档">
      <header className={cn('workspace-bar relative z-40 flex h-11 shrink-0 items-center', skin.header)} data-drag-region>
        <h1 className={cn('shrink-0 whitespace-nowrap', skin.h1)}>飞书云文档</h1>
        {status.data
          ? (
              <Tabs
                items={[
                  { id: 'docs', label: '云空间' },
                  { id: 'wiki', label: '知识库' },
                ]}
                value={section}
                onChange={setSection}
                label="飞书内容"
                className={cn('self-stretch [-webkit-app-region:no-drag]', skin.Tabs)}
                cursorClassName={skin.Tabs2}
                itemClassName={skin.Tabs3}
              />
            )
          : null}
        <TitlebarControlsSlot />
      </header>
      {status.isPending || !status.data
        ? (
            <div className={skin.container2}>
              {status.isPending
                ? <p role="status" className={skin.secondary2}>正在读取飞书连接…</p>
                : (
                    <div className={skin.container3}>
                      <p className={skin.secondary2}>连接飞书后即可浏览和编辑云文档。</p>
                      <Button variant="ghost" onClick={openSettings}>
                        <ExternalLink />
                        前往飞书设置
                      </Button>
                    </div>
                  )}
            </div>
          )
        : (
            <>
              {section === 'wiki'
                ? <FeishuWiki onOpenDocument={file => openDocument.mutate(file)} />
                : (
                    <section aria-label="飞书云空间" className={CLOUD_DOCS_BODY_CLS}>
                      <CloudDocsToolbar
                        refreshing={searchQuery ? search.isFetching : rootList.isFetching}
                        onRefresh={() => {
                          if (searchQuery) {
                            void search.refetch()
                          }
                          else {
                            void client.refetchQueries({
                              queryKey: cloudDocsQueryKeys.feishu.folders,
                              type: 'active',
                            })
                          }
                        }}
                        leading={(
                          <form
                            role="search"
                            className="w-full max-w-64"
                            onSubmit={(event) => {
                              event.preventDefault()
                              const query = searchText.trim()
                              if (!query || search.isFetching)
                                return
                              setSearchQuery(query)
                              setPath([])
                              setShowFolderForm(false)
                            }}
                          >
                            <SearchField
                              ref={searchInputRef}
                              size="lg"
                              aria-label="搜索飞书文档"
                              placeholder="搜索文档和文件夹"
                              value={searchText}
                              onChange={event => setSearchText(event.target.value)}
                            >
                              {searchText || searchQuery
                                ? (
                                    <Button
                                      type="button"
                                      size="icon-xs"
                                      variant="ghost"
                                      aria-label="清除搜索"
                                      title="清除搜索"
                                      className={CLOUD_DOCS_FOCUS_CLS}
                                      onClick={() => {
                                        setSearchQuery('')
                                        setSearchText('')
                                        searchInputRef.current?.focus()
                                      }}
                                    >
                                      <X />
                                    </Button>
                                  )
                                : null}
                              <Button
                                type="submit"
                                size="icon-xs"
                                variant="ghost"
                                aria-label="搜索"
                                title="搜索"
                                className={CLOUD_DOCS_FOCUS_CLS}
                                disabled={!searchText.trim() || search.isFetching}
                              >
                                <Search />
                              </Button>
                            </SearchField>
                          </form>
                        )}
                      >
                        <div role="group" aria-label="新建和导入" className="flex shrink-0 items-center">
                          <Button className={cn(skin.action2, CLOUD_DOCS_FOCUS_CLS)} disabled={treeBusy} onClick={() => create.mutate()}>
                            <Plus />
                            {create.isPending
                              ? '正在新建…'
                              : importMarkdown.isPending ? '正在导入…' : '新建文档'}
                          </Button>
                          <DropdownMenu.Root>
                            <DropdownMenu.Trigger asChild>
                              <Button
                                size="icon"
                                aria-label="更多新建和导入操作"
                                className={cn(skin.action3, CLOUD_DOCS_FOCUS_CLS)}
                                disabled={treeBusy}
                              >
                                <ChevronDown />
                              </Button>
                            </DropdownMenu.Trigger>
                            <DropdownMenu.Portal>
                              <DropdownMenu.Content
                                align="end"
                                sideOffset={4}
                                className={MENU_PANEL_CLS}
                                onCloseAutoFocus={(event) => {
                                  if (!focusFolderInputRef.current)
                                    return
                                  focusFolderInputRef.current = false
                                  if (folderInputRef.current) {
                                    event.preventDefault()
                                    folderInputRef.current.focus()
                                  }
                                }}
                              >
                                <Surface variant="menu" />
                                <DropdownMenu.Item
                                  className={menuItemCls(false)}
                                  onSelect={() => {
                                    focusFolderInputRef.current = true
                                    setShowFolderForm(true)
                                  }}
                                >
                                  <Folder className={skin.Folder2} />
                                  新建文件夹
                                </DropdownMenu.Item>
                                <DropdownMenu.Item className={menuItemCls(false)} onSelect={() => markdownInputRef.current?.click()}>
                                  <Upload className={skin.Upload} />
                                  导入 Markdown
                                </DropdownMenu.Item>
                              </DropdownMenu.Content>
                            </DropdownMenu.Portal>
                          </DropdownMenu.Root>
                          <input
                            ref={markdownInputRef}
                            className="hidden"
                            type="file"
                            accept=".md,text/markdown,text/plain"
                            onChange={(event) => {
                              const file = event.currentTarget.files?.[0]
                              event.currentTarget.value = ''
                              if (file)
                                importMarkdown.mutate(file)
                            }}
                          />
                        </div>
                      </CloudDocsToolbar>

                      {showFolderForm
                        ? (
                            <form
                              className="w-full max-w-xl shrink-0"
                              onSubmit={(event) => {
                                event.preventDefault()
                                if (folderName.trim() && !createFolder.isPending)
                                  createFolder.mutate(folderName.trim())
                              }}
                            >
                              <SearchField
                                ref={folderInputRef}
                                size="lg"
                                icon={<Folder />}
                                aria-label="新文件夹名称"
                                maxLength={100}
                                placeholder="输入文件夹名称"
                                value={folderName}
                                onChange={event => setFolderName(event.target.value)}
                              >
                                <Button type="submit" size="sm" disabled={!folderName.trim() || createFolder.isPending}>
                                  <FolderPlus />
                                  {createFolder.isPending ? '正在创建…' : '创建'}
                                </Button>
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="sm"
                                  onClick={() => {
                                    setShowFolderForm(false)
                                    setFolderName('')
                                  }}
                                >
                                  取消
                                </Button>
                              </SearchField>
                            </form>
                          )
                        : null}

                      <ScrollPane className={CLOUD_DOCS_LIST_CLS}>
                        <div className={cn('flex min-w-0 flex-1 flex-col', skin.container4)}>
                          {searchQuery && search.data
                            ? (
                                <div className={cn('flex items-center justify-between', skin.container5)}>
                                  <h2 className={skin.h2}>搜索结果</h2>
                                  <span className={skin.secondary2}>
                                    {search.data.total}
                                    {' '}
                                    项
                                  </span>
                                </div>
                              )
                            : null}
                          {searchQuery && search.isPending
                            ? <p role="status" className={skin.secondary3}>正在搜索…</p>
                            : null}
                          {searchQuery && search.isError
                            ? (
                                <Button variant="ghost" size="sm" onClick={() => void search.refetch()}>
                                  <RefreshCw />
                                  重试搜索
                                </Button>
                              )
                            : null}
                          {searchQuery && search.data && !search.isError && !files.length
                            ? <p className={skin.secondary3}>没有找到匹配的内容。</p>
                            : null}
                          <InfiniteListStates
                            query={rootList}
                            enabled={!searchQuery}
                            hasItems={files.length > 0}
                            loadingText="正在读取云空间…"
                            emptyText="此目录为空。"
                          >
                            <ul aria-label={searchQuery ? '飞书搜索结果' : '飞书云空间文件树'} className={skin.ul2}>
                              <VirtualRows items={files} rowHeight={34} keep={item => tokens.has(item.token) || dragSourceToken === item.token}>
                                {item => (
                                  <FeishuTreeItem
                                    expansion={expansion}
                                    key={item.token}
                                    file={item}
                                    path={[]}
                                    selectedPath={path}
                                    busy={treeBusy}
                                    drag={searchQuery ? undefined : treeDrag}
                                    onSelectFolder={(nextPath) => {
                                      setPath(nextPath)
                                      setSearchQuery('')
                                      setSearchText('')
                                      setShowFolderForm(false)
                                      create.reset()
                                    }}
                                    onOpenDocument={(file) => {
                                      openDocument.reset()
                                      openDocument.mutate(file)
                                    }}
                                    onAction={(file, action) => {
                                      setActionName(action === 'copy'
                                        ? `${file.name} - 副本`
                                        : file.name)
                                      setDestinationChosen(false)
                                      setFileAction({ file, action })
                                      manage.reset()
                                    }}
                                  />
                                )}
                              </VirtualRows>
                            </ul>
                          </InfiniteListStates>
                          {!searchQuery
                            ? (
                                <div
                                  className={cn('flex-1', skin.container6, dragSourceToken && ['min-h-8', skin.container7], dropTargetKey === '' && DROP_HIGHLIGHT)}
                                  {...treeDrag.dropProps([])}
                                >
                                  {dropTargetKey === ''
                                    ? <p className={cn('pointer-events-none', skin.description)}>移到根目录</p>
                                    : null}
                                </div>
                              )
                            : null}
                        </div>
                      </ScrollPane>
                    </section>
                  )}
            </>
          )}
      <ModalPresence>
        {fileAction?.action === 'delete'
          ? (
              <ConfirmDialog
                title="删除云空间文件"
                busy={manage.isPending}
                onCancel={() => setFileAction(null)}
                onConfirm={() => manage.mutate({
                  file: fileAction.file,
                  input: { action: 'delete' },
                })}
              >
                <p className={cn('wrap-break-word', skin.secondary4)}>
                  确定删除“
                  {displayName(fileAction.file)}
                  ”吗？
                </p>
              </ConfirmDialog>
            )
          : fileAction
            ? (
                <ModalShell z={OVERLAY_Z.confirm} onDismiss={() => setFileAction(null)} dismissOnBackdrop escClose panelClassName={`w-[28rem] ${skin.ModalShell}`}>
                  <h2 className={skin.h22}>
                    {fileAction.action === 'rename'
                      ? '重命名文件'
                      : fileAction.action === 'copy'
                        ? '复制文件'
                        : '移动文件'}
                  </h2>
                  {fileAction.action !== 'move'
                    ? <Input aria-label="文件名称" autoFocus maxLength={200} value={actionName} onChange={event => setActionName(event.target.value)} />
                    : null}
                  {fileAction.action !== 'rename'
                    ? (
                        <div className={cn('flex items-center justify-between', skin.container8)}>
                          <span className={skin.secondary5}>
                            {destinationChosen
                              ? destinationFolder ? '已选择目标文件夹' : '我的空间'
                              : '目标文件夹：我的空间'}
                          </span>
                          <Button size="sm" variant="ghost" disabled={manage.isPending} onClick={() => setPickingFolder(true)}>
                            <FolderOpen />
                            选择文件夹
                          </Button>
                        </div>
                      )
                    : null}
                  <DialogFooter
                    className={skin.DialogFooter}
                    cancel={{
                      label: '取消',
                      onClick: () => setFileAction(null),
                      disabled: manage.isPending,
                    }}
                    confirm={{
                      label: manage.isPending ? '正在提交…' : '确认',
                      disabled: manage.isPending || (fileAction.action !== 'move' && !actionName.trim()) || (fileAction.action !== 'rename' && !destinationChosen),
                      onClick: () => {
                        const input: FeishuFileAction = fileAction.action === 'rename'
                          ? {
                              action: 'rename',
                              name: actionName.trim(),
                            }
                          : fileAction.action === 'copy'
                            ? {
                                action: 'copy',
                                name: actionName.trim(),
                                folder: destinationFolder,
                              }
                            : { action: 'move', folder: destinationFolder }
                        manage.mutate({ file: fileAction.file, input })
                      },
                    }}
                  />
                </ModalShell>
              )
            : null}
      </ModalPresence>
      <ModalPresence>
        {pickingFolder
          ? (
              <FeishuFolderPicker
                onClose={() => setPickingFolder(false)}
                onSelect={(selected) => {
                  setDestinationFolder(selected)
                  setDestinationChosen(true)
                  setPickingFolder(false)
                }}
              />
            )
          : null}
      </ModalPresence>
    </section>
  )
}
