import { TitlebarControlsSlot } from '@renderer/app/components/TitlebarControls'
import { Button } from '@renderer/components/ui/Button'
import ScrollPane from '@renderer/components/ui/ScrollPane'
import { CloudDocsToolbar } from '@renderer/features/cloud-docs/components/CloudDocsActions'
import { CLOUD_DOCS_BODY_CLS, CLOUD_DOCS_LIST_CLS, CLOUD_DOCS_ROW_BUTTON_CLS, CLOUD_DOCS_ROW_CLS } from '@renderer/features/cloud-docs/components/layout'
import InfiniteListStates from '@renderer/features/cloud-docs/InfiniteListStates'
import { cloudDocsQueryKeys } from '@renderer/features/cloud-docs/queryKeys'
import { useQueryErrorToast } from '@renderer/features/cloud-docs/useQueryErrorToast'
import { cn } from '@renderer/lib/cn'
import { GoogleDocsPage as skin } from '@renderer/themes/parts/cloudDocs'
import { type GoogleDocsFile } from '@shared/cloudDocs/googleDocs'
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ExternalLink, FileText, LoaderCircle, RefreshCw } from 'lucide-react'
import toast from 'react-hot-toast'

function modifiedLabel(file: GoogleDocsFile): string {
  if (!file.modifiedTime)
    return ''
  const modified = new Date(file.modifiedTime)
  return Number.isNaN(modified.getTime())
    ? ''
    : modified.toLocaleString()
}

export default function GoogleDocsPage({ openSettings }: { openSettings: () => void }) {
  const client = useQueryClient()
  const status = useQuery({
    queryKey: cloudDocsQueryKeys.google.status,
    queryFn: () => window.api.googleDocsStatus(),
    retry: false,
  })
  const files = useInfiniteQuery({
    queryKey: cloudDocsQueryKeys.google.documents,
    queryFn: ({ pageParam }) => window.api.googleDocsList(pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: last => last.nextPageToken,
    enabled: Boolean(status.data?.connection),
    retry: false,
  })
  const open = useMutation({
    mutationFn: (fileId: string) => window.api.googleDocsOpen(fileId),
    onError: error => toast.error(error instanceof Error
      ? error.message
      : '无法打开 Google Docs 文档。'),
  })

  useQueryErrorToast(files)

  const documents = files.data?.pages.flatMap(page => page.files) ?? []
  const incompleteSearch = files.data?.pages.some(page => page.incompleteSearch) ?? false

  return (
    <section className={cn('flex h-full flex-col', skin.sectionBgPanel)} aria-label="Google Docs">
      <header className={cn('workspace-bar relative z-40 flex h-11 shrink-0 items-center', skin.header)} data-drag-region>
        <h1 className={cn('shrink-0 whitespace-nowrap', skin.h1)}>Google Docs</h1>
        <TitlebarControlsSlot />
      </header>

      {status.isPending
        ? (
            <div className={cn('flex flex-1 items-center justify-center', skin.secondary)} role="status">
              <LoaderCircle aria-hidden="true" className={skin.LoaderCircle} size={16} />
              正在读取 Google 连接…
            </div>
          )
        : status.isError
          ? (
              <div className={skin.secondary2}>
                <p>无法读取 Google 连接状态。</p>
                <Button variant="ghost" size="sm" disabled={status.isFetching} onClick={() => void status.refetch()}>
                  <RefreshCw />
                  重试
                </Button>
              </div>
            )
          : !status.data.connection
              ? (
                  <div className={cn('max-w-xl', skin.secondary2)}>
                    <p>{status.data.configured ? '连接 Google 账号后即可浏览 Drive 中的 Google Docs。' : 'PaperBrain 尚未配置 Google OAuth Client ID。'}</p>
                    <Button variant="ghost" onClick={openSettings}>
                      <ExternalLink />
                      前往 Google Docs 设置
                    </Button>
                  </div>
                )
              : (
                  <div className={CLOUD_DOCS_BODY_CLS}>
                    <CloudDocsToolbar
                      refreshing={files.isFetching}
                      onRefresh={() => void client.resetQueries({
                        queryKey: cloudDocsQueryKeys.google.documents,
                      })}
                      leading={(
                        <p className={skin.secondary3} title={status.data.connection.email ?? status.data.connection.name}>
                          {status.data.connection.email ?? status.data.connection.name}
                        </p>
                      )}
                    />
                    <ScrollPane className={CLOUD_DOCS_LIST_CLS}>
                      <div className={cn('flex min-w-0 flex-1 flex-col', skin.container)}>
                        {incompleteSearch
                          ? <p role="status" className={skin.description}>Google Drive 未能搜索全部共享云端硬盘，当前列表可能不完整。</p>
                          : null}
                        <InfiniteListStates
                          query={files}
                          hasItems={documents.length > 0}
                          loadingText="正在读取文档列表…"
                          emptyText="Drive 中没有可访问的 Google Docs。"
                          errorText="无法读取 Google Docs 列表。"
                        >
                          {documents.length > 0
                            ? (
                                <ul className={skin.ul}>
                                  {documents.map((file) => {
                                    const modified = modifiedLabel(file)
                                    return (
                                      <li key={file.id} className={CLOUD_DOCS_ROW_CLS}>
                                        <Button
                                          variant="ghost"
                                          size="sm"
                                          className={CLOUD_DOCS_ROW_BUTTON_CLS}
                                          disabled={open.isPending}
                                          aria-label={`在浏览器打开 ${file.name}`}
                                          onClick={() => open.mutate(file.id)}
                                        >
                                          <FileText aria-hidden="true" className={skin.FileText} />
                                          <span className={cn('min-w-0 flex-1 text-left', skin.label)} title={file.name}>{file.name}</span>
                                          {modified
                                            ? <time dateTime={file.modifiedTime} className={cn('hidden shrink-0 sm:block', skin.time)}>{modified}</time>
                                            : null}
                                          <ExternalLink aria-hidden="true" className={skin.ExternalLink} />
                                        </Button>
                                      </li>
                                    )
                                  })}
                                </ul>
                              )
                            : null}
                        </InfiniteListStates>
                      </div>
                    </ScrollPane>
                  </div>
                )}
    </section>
  )
}
