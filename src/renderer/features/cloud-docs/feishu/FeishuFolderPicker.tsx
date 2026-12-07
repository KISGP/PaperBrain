import { Button } from '@renderer/components/ui/Button'
import ModalShell from '@renderer/components/ui/ModalShell'
import { DialogFooter } from '@renderer/components/widget/DialogFooter'
import InfiniteListStates from '@renderer/features/cloud-docs/InfiniteListStates'
import { cloudDocsQueryKeys } from '@renderer/features/cloud-docs/queryKeys'
import { useQueryErrorToast } from '@renderer/features/cloud-docs/useQueryErrorToast'
import { OVERLAY_Z } from '@renderer/styles/overlayZ'
import { type FeishuFile } from '@shared/cloudDocs/feishu'
import { useInfiniteQuery } from '@tanstack/react-query'
import { ChevronRight, Folder, FolderCheck, Home } from 'lucide-react'
import { useState } from 'react'

/**
 * @description 选择飞书云空间中的目标文件夹。
 */
export default function FeishuFolderPicker({
  onSelect,
  onClose,
}: {
  onSelect: (folder?: string) => void
  onClose: () => void
}) {
  const [path, setPath] = useState<FeishuFile[]>([])
  const folder = path.at(-1)?.token
  const list = useInfiniteQuery({
    queryKey: cloudDocsQueryKeys.feishu.folder(folder),
    queryFn: ({ pageParam }) => window.api.feishuList(folder, pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: page => page.nextPage,
    retry: false,
  })
  const folders = list.data?.pages.flatMap(page => page.files).filter(item => item.type === 'folder') ?? []

  useQueryErrorToast(list)

  return (
    <ModalShell z={OVERLAY_Z.confirm} onDismiss={onClose} dismissOnBackdrop escClose panelClassName="flex max-h-[min(75vh,42rem)] w-[34rem] flex-col p-5">
      <h2 className="mb-3 text-lg font-semibold text-text">选择目标文件夹</h2>
      <nav className="mb-3 flex flex-wrap items-center gap-1 text-sm" aria-label="目标文件夹路径">
        <Button variant="ghost" size="sm" onClick={() => setPath([])}>
          <Home />
          我的空间
        </Button>
        {path.map((item, index) => (
          <span key={item.token} className="flex items-center gap-1 text-muted">
            /
            <Button variant="ghost" size="sm" onClick={() => setPath(path.slice(0, index + 1))}>{item.name}</Button>
          </span>
        ))}
      </nav>
      <div className="min-h-0 flex-1 overflow-y-auto rounded-md border border-hairline">
        <InfiniteListStates
          query={list}
          hasItems={folders.length > 0}
          loadingText="正在读取文件夹…"
          emptyText="此处没有子文件夹。"
          pageText="加载更多文件夹"
        >
          {folders.map(item => (
            <Button
              key={item.token}
              type="button"
              variant="ghost"
              className="flex h-auto w-full items-center justify-start gap-2 rounded-none border-b border-hairline px-3 py-2 text-left text-sm text-text hover:bg-hover"
              onClick={() => setPath([...path, item])}
            >
              <Folder className="size-4 shrink-0" />
              <span className="min-w-0 flex-1 truncate">{item.name || '未命名文件夹'}</span>
              <ChevronRight className="size-4 text-muted" />
            </Button>
          ))}
        </InfiniteListStates>
      </div>
      <DialogFooter
        className="mt-4"
        cancel={{ label: '取消', onClick: onClose }}
        confirm={{
          label: '选择当前文件夹',
          icon: <FolderCheck />,
          disabled: list.isPending || (list.isError && !list.isFetchNextPageError),
          onClick: () => onSelect(folder),
        }}
      />
    </ModalShell>
  )
}
