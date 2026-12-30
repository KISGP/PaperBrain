import { Button } from '@renderer/components/ui/Button'
import ModalShell from '@renderer/components/ui/ModalShell'
import { DialogFooter } from '@renderer/components/widget/DialogFooter'
import InfiniteListStates from '@renderer/features/cloud-docs/InfiniteListStates'
import { cloudDocsQueryKeys } from '@renderer/features/cloud-docs/queryKeys'
import { useQueryErrorToast } from '@renderer/features/cloud-docs/useQueryErrorToast'
import { cn } from '@renderer/lib/cn'
import { FeishuFolderPicker as skin } from '@renderer/themes/parts/cloudDocs'
import { OVERLAY_Z } from '@renderer/themes/shared/overlayZ'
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
    <ModalShell z={OVERLAY_Z.confirm} onDismiss={onClose} dismissOnBackdrop escClose panelClassName={`flex max-h-[min(75vh,42rem)] w-[34rem] flex-col ${skin.ModalShell}`}>
      <h2 className={skin.h2}>选择目标文件夹</h2>
      <nav className={cn('flex flex-wrap items-center', skin.nav)} aria-label="目标文件夹路径">
        <Button variant="ghost" size="sm" onClick={() => setPath([])}>
          <Home />
          我的空间
        </Button>
        {path.map((item, index) => (
          <span key={item.token} className={cn('flex items-center', skin.secondary)}>
            /
            <Button variant="ghost" size="sm" onClick={() => setPath(path.slice(0, index + 1))}>{item.name}</Button>
          </span>
        ))}
      </nav>
      <div className={cn('min-h-0 flex-1 overflow-y-auto', skin.container)}>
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
              className={cn('flex h-auto w-full items-center justify-start text-left', skin.action)}
              onClick={() => setPath([...path, item])}
            >
              <Folder className={cn('shrink-0', skin.Folder)} />
              <span className={cn('min-w-0 flex-1', skin.label)}>{item.name || '未命名文件夹'}</span>
              <ChevronRight className={skin.ChevronRight} />
            </Button>
          ))}
        </InfiniteListStates>
      </div>
      <DialogFooter
        className={skin.DialogFooter}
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
