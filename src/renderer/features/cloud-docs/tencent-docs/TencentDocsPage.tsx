import * as DropdownMenu from '@radix-ui/react-dropdown-menu'
import { TitlebarControlsSlot } from '@renderer/app/components/TitlebarControls'
import { Button } from '@renderer/components/ui/Button'
import { Input } from '@renderer/components/ui/Input'
import ModalShell, { ModalPresence } from '@renderer/components/ui/ModalShell'
import ScrollPane from '@renderer/components/ui/ScrollPane'
import { Textarea } from '@renderer/components/ui/Textarea'
import { DialogFooter } from '@renderer/components/widget/DialogFooter'
import { CloudDocActionsMenu, CloudDocsToolbar } from '@renderer/features/cloud-docs/components/CloudDocsActions'
import { CLOUD_DOCS_BODY_CLS, CLOUD_DOCS_FOCUS_CLS, CLOUD_DOCS_LIST_CLS, CLOUD_DOCS_ROW_BUTTON_CLS, CLOUD_DOCS_ROW_CLS } from '@renderer/features/cloud-docs/components/layout'
import InfiniteListStates from '@renderer/features/cloud-docs/InfiniteListStates'
import { cloudDocsQueryKeys } from '@renderer/features/cloud-docs/queryKeys'
import { cn } from '@renderer/lib/cn'
import { TencentDocsPage as skin } from '@renderer/themes/parts/cloudDocs'
import { menuItemCls } from '@renderer/themes/shared/menu'
import { OVERLAY_Z } from '@renderer/themes/shared/overlayZ'
import { type TencentDocsEntry } from '@shared/cloudDocs/tencentDocs'
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ExternalLink, FilePlus2, FileText, Folder, Home, Plus, RefreshCw } from 'lucide-react'
import { useState } from 'react'
import toast from 'react-hot-toast'

function DocumentActions({ file, editorFallback, openingBrowser, onOpenInBrowser, onClose }: {
  file: TencentDocsEntry
  editorFallback?: boolean
  openingBrowser: boolean
  onOpenInBrowser: (url: string) => void
  onClose: () => void
}) {
  const [content, setContent] = useState('')
  const smart = useQuery({
    queryKey: cloudDocsQueryKeys.tencent.smartDocument(file.id),
    queryFn: () => window.api.tencentDocsIsSmartDocument(file.id),
    retry: false,
  })
  const append = useMutation({
    mutationFn: () => window.api.tencentDocsAppend(file.id, content),
    onSuccess: () => {
      toast.success('已追加正文。')
      onClose()
    },
  })
  const busy = openingBrowser || append.isPending
  const url = file.url

  return (
    <ModalShell z={OVERLAY_Z.modal} ariaLabel={file.title || '腾讯文档'} panelClassName={`w-full max-w-lg ${skin.ModalShell}`}>
      <form
        className={skin.form}
        onSubmit={(event) => {
          event.preventDefault()
          if (!busy && smart.data && content.trim())
            append.mutate()
        }}
      >
        <h2 className={cn('wrap-break-word', skin.h2)}>{file.title || '无标题文档'}</h2>
        {editorFallback
          ? url
            ? (
                <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => onOpenInBrowser(url)}>
                  <ExternalLink aria-hidden="true" />
                  在浏览器打开
                </Button>
              )
            : <p className={skin.secondary}>此文档未返回网页链接。</p>
          : null}
        {smart.isPending
          ? <p role="status" className={skin.secondary}>正在读取文档类型…</p>
          : null}
        {smart.isError
          ? (
              <div className={cn('flex items-center', skin.divTextDangerText)}>
                <p role="alert">{smart.error.message}</p>
                <Button variant="ghost" size="sm" type="button" disabled={smart.isFetching} onClick={() => void smart.refetch()}>
                  <RefreshCw />
                  重试
                </Button>
              </div>
            )
          : null}
        {smart.data
          ? (
              <label className={cn('block', skin.label)}>
                <span>追加正文</span>
                <Textarea
                  rows={6}
                  maxLength={100_000}
                  className={skin.Textarea}
                  placeholder="输入文本或 Markdown，追加到文档末尾"
                  disabled={busy}
                  value={content}
                  onChange={event => setContent(event.target.value)}
                />
              </label>
            )
          : null}
        {smart.data === false && !editorFallback
          ? <p className={skin.secondary}>仅腾讯智能文档支持追加正文。</p>
          : null}
        {append.isError
          ? <p role="alert" className={skin.pTextDangerText}>{append.error.message}</p>
          : null}
        <DialogFooter
          cancel={{ label: '关闭', onClick: onClose, disabled: busy }}
          confirm={smart.data
            ? {
                label: append.isPending
                  ? '正在追加…'
                  : '追加正文',
                submit: true,
                disabled: busy || !content.trim(),
              }
            : undefined}
        />
      </form>
    </ModalShell>
  )
}

function DocumentList() {
  const client = useQueryClient()
  const [path, setPath] = useState<TencentDocsEntry[]>([])
  const [title, setTitle] = useState<string | null>(null)
  const [selected, setSelected] = useState<{ file: TencentDocsEntry, editorFallback?: boolean }>()
  const folderId = path.at(-1)?.id
  const folderKey = cloudDocsQueryKeys.tencent.folder(folderId)
  const files = useInfiniteQuery({
    queryKey: folderKey,
    queryFn: ({ pageParam }) => window.api.tencentDocsList(folderId, pageParam),
    initialPageParam: 0,
    getNextPageParam: page => page.nextStart,
    retry: false,
  })
  const openInBrowser = useMutation({
    mutationFn: (url: string) => window.api.tencentDocsOpen(url),
    onError: error => toast.error(error.message),
  })
  const open = useMutation({
    mutationFn: async (file: TencentDocsEntry) => {
      if (file.url)
        await window.api.tencentDocsOpenEditor(file.id, file.url, file.title)
      else
        setSelected({ file, editorFallback: true })
    },
    onError: (error, file) => {
      setSelected({ file, editorFallback: true })
      toast.error(error.message)
    },
  })
  const create = useMutation({
    mutationFn: (name: string) => window.api.tencentDocsCreate(name, folderId),
    onSuccess: (file) => {
      setTitle(null)
      open.mutate(file)
      void client.resetQueries({ queryKey: folderKey })
    },
  })
  const entries = [
    ...new Map(files.data?.pages.flatMap(page => page.entries.map(entry => [entry.id, entry] as const))).values(),
  ]
  const busy = create.isPending || open.isPending

  return (
    <div className={CLOUD_DOCS_BODY_CLS}>
      <CloudDocsToolbar
        refreshing={files.isFetching}
        onRefresh={() => void client.resetQueries({ queryKey: folderKey })}
        leading={(
          <nav aria-label="腾讯文档目录" className={cn('flex min-w-0 flex-wrap items-center', skin.nav)}>
            <Button type="button" variant="ghost" size="sm" disabled={!path.length || create.isPending} onClick={() => setPath([])}>
              <Home />
              我的文档
            </Button>
            {path.map((folder, index) => (
              <span className={cn('flex min-w-0 items-center', skin.secondary2)} key={folder.id}>
                /
                {index === path.length - 1
                  ? <span className={skin.label2} aria-current="page">{folder.title}</span>
                  : <Button type="button" variant="ghost" size="sm" disabled={create.isPending} onClick={() => setPath(path.slice(0, index + 1))}>{folder.title}</Button>}
              </span>
            ))}
          </nav>
        )}
      >
        <Button
          type="button"
          className={CLOUD_DOCS_FOCUS_CLS}
          disabled={title !== null || busy}
          onClick={() => {
            create.reset()
            setTitle('')
          }}
        >
          <Plus />
          新建智能文档
        </Button>
      </CloudDocsToolbar>

      {title !== null
        ? (
            <form
              className={cn('flex shrink-0 flex-wrap items-center', skin.form2)}
              onSubmit={(event) => {
                event.preventDefault()
                if (!create.isPending && title.trim())
                  create.mutate(title.trim())
              }}
            >
              <Input aria-label="文档标题" placeholder="文档标题" maxLength={36} className="min-w-40 flex-1" disabled={create.isPending} value={title} onChange={event => setTitle(event.target.value)} />
              <Button type="submit" size="sm" disabled={!title.trim() || create.isPending}>
                <Plus />
                {create.isPending
                  ? '正在创建…'
                  : '创建智能文档'}
              </Button>
              <Button type="button" size="sm" variant="ghost" disabled={create.isPending} onClick={() => setTitle(null)}>取消</Button>
              {create.isError
                ? <p role="alert" className={cn('w-full', skin.pTextDangerText)}>{create.error.message}</p>
                : null}
            </form>
          )
        : null}
      <ScrollPane className={CLOUD_DOCS_LIST_CLS}>
        <div className={cn('flex min-w-0 flex-1 flex-col', skin.container)}>
          <InfiniteListStates
            query={files}
            hasItems={entries.length > 0}
            loadingText="正在读取文档…"
            emptyText="此目录为空。"
            errorText
          >
            {entries.length > 0
              ? (
                  <ul className={skin.ul}>
                    {entries.map((entry) => {
                      const name = entry.title || '无标题'
                      const url = entry.url
                      return (
                        <li key={entry.id} className={CLOUD_DOCS_ROW_CLS}>
                          <Button
                            variant="ghost"
                            size="sm"
                            className={CLOUD_DOCS_ROW_BUTTON_CLS}
                            disabled={busy}
                            onClick={() => {
                              if (entry.isFolder) {
                                setPath([...path, entry])
                                setTitle(null)
                              }
                              else {
                                open.mutate(entry)
                              }
                            }}
                          >
                            {entry.isFolder
                              ? <Folder aria-hidden="true" className={skin.Folder} />
                              : <FileText aria-hidden="true" className={skin.FileText} />}
                            <span className={cn('min-w-0 flex-1 text-left', skin.label3)} title={name}>{name}</span>
                          </Button>
                          {!entry.isFolder
                            ? (
                                <CloudDocActionsMenu name={name} disabled={busy}>
                                  {url
                                    ? (
                                        <DropdownMenu.Item className={menuItemCls(false)} disabled={openInBrowser.isPending} onSelect={() => openInBrowser.mutate(url)}>
                                          <ExternalLink aria-hidden="true" className={skin.ExternalLink} />
                                          在浏览器打开
                                        </DropdownMenu.Item>
                                      )
                                    : null}
                                  <DropdownMenu.Item className={menuItemCls(false)} onSelect={() => setSelected({ file: entry })}>
                                    <FilePlus2 aria-hidden="true" className={skin.FilePlus2} />
                                    追加正文
                                  </DropdownMenu.Item>
                                </CloudDocActionsMenu>
                              )
                            : null}
                        </li>
                      )
                    })}
                  </ul>
                )
              : null}
          </InfiniteListStates>
        </div>
      </ScrollPane>
      <ModalPresence>
        {selected
          ? (
              <DocumentActions
                key={selected.file.id}
                file={selected.file}
                editorFallback={selected.editorFallback}
                openingBrowser={openInBrowser.isPending}
                onOpenInBrowser={openInBrowser.mutate}
                onClose={() => setSelected(undefined)}
              />
            )
          : null}
      </ModalPresence>
    </div>
  )
}

export default function TencentDocsPage({ openSettings }: { openSettings: () => void }) {
  const status = useQuery({
    queryKey: cloudDocsQueryKeys.tencent.status,
    queryFn: () => window.api.tencentDocsStatus(),
    retry: false,
  })
  return (
    <section className={cn('flex h-full flex-col', skin.sectionBgPanel)} aria-label="腾讯文档">
      <header className={cn('workspace-bar relative z-40 flex h-11 shrink-0 items-center', skin.header)} data-drag-region>
        <h1 className={cn('shrink-0 whitespace-nowrap', skin.h1)}>腾讯文档</h1>
        <TitlebarControlsSlot />
      </header>
      {status.isPending
        ? <p role="status" className={skin.secondary3}>正在读取腾讯文档连接…</p>
        : status.isError
          ? (
              <div className={skin.container2}>
                <p role="alert" className={skin.pTextDangerText}>{status.error.message}</p>
                <Button variant="ghost" onClick={() => void status.refetch()}>
                  <RefreshCw />
                  重试
                </Button>
              </div>
            )
          : status.data.connected
            ? <DocumentList />
            : (
                <div className={skin.secondary4}>
                  <p>连接腾讯文档后即可浏览文档和创建智能文档。</p>
                  <Button variant="ghost" onClick={openSettings}>
                    <ExternalLink />
                    前往腾讯文档设置
                  </Button>
                </div>
              )}
    </section>
  )
}
