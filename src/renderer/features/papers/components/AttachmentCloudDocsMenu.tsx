import * as ContextMenu from '@radix-ui/react-context-menu'
import BrandIcon from '@renderer/components/ui/BrandIcon'
import { Button } from '@renderer/components/ui/Button'
import { CLOUD_DOCS_UPLOAD_TOAST_CLS } from '@renderer/features/cloud-docs/components/layout'
import { uploadedDocumentQueryKeys } from '@renderer/features/cloud-docs/queryKeys'
import { useCloudDocsConnections } from '@renderer/features/cloud-docs/useCloudDocsConnections'
import { cn } from '@renderer/lib/cn'
import { AttachmentCloudDocsMenu as skin } from '@renderer/themes/parts/papers'
import { MENU_PANEL_CLS, menuItemCls } from '@renderer/themes/shared/menu'
import { CLOUD_DOCS_PROVIDER, type CloudDocsProvider, type CloudDocsUploadResult } from '@shared/cloudDocs/provider'
import { useQueryClient } from '@tanstack/react-query'
import { ChevronRight, CloudUpload } from 'lucide-react'
import { type ReactNode } from 'react'
import toast from 'react-hot-toast'

const activeUploads = new Set<string>()
function UploadNotice({ title, detail, action }: { title: string, detail: string, action?: ReactNode }) {
  return (
    <div className={cn('flex w-full min-w-0 items-center', skin.container)}>
      <div className="min-w-0 flex-1">
        <p className={cn('wrap-break-word', skin.label)}>{title}</p>
        <p className={cn('wrap-break-word whitespace-pre-line', skin.secondary)}>{detail}</p>
      </div>
      {action}
    </div>
  )
}

async function openDocument(provider: CloudDocsProvider, document: CloudDocsUploadResult) {
  switch (provider) {
    case CLOUD_DOCS_PROVIDER.feishu:
      await window.api.feishuOpenEditor(document.id, document.title, 'docx')
      break
    case CLOUD_DOCS_PROVIDER.tencent:
      if (document.url)
        await window.api.tencentDocsOpenEditor(document.id, document.url, document.title)
      break
    case CLOUD_DOCS_PROVIDER.google:
      await window.api.googleDocsOpen(document.id)
      break
  }
}

export default function AttachmentCloudDocsMenu({ paperId, fileName }: { paperId: string, fileName: string }) {
  const queryClient = useQueryClient()
  const { connectedProviders } = useCloudDocsConnections()
  if (!connectedProviders.length)
    return null

  async function upload(provider: CloudDocsProvider, label: string) {
    const key = JSON.stringify([paperId, fileName, provider])
    if (activeUploads.has(key))
      return
    activeUploads.add(key)
    const toastId = toast.loading(
      <UploadNotice title={`正在上传到 ${label}`} detail={fileName.split('/').at(-1) || fileName} />,
      { duration: Infinity, className: CLOUD_DOCS_UPLOAD_TOAST_CLS },
    )
    try {
      const document = await window.api.uploadAttachmentToCloudDocs(paperId, fileName, provider)
      void queryClient.invalidateQueries({ queryKey: uploadedDocumentQueryKeys[provider] })
      const notify = document.incomplete ? toast.error : toast.success
      const title = document.incomplete
        ? `${label} · ${document.title}`
        : `已上传到 ${label}`
      const detail = document.incomplete ?? document.title
      const imageNote = document.omittedImages ? '\n本地和内嵌图片保留在附件中。' : ''
      notify(
        <UploadNotice
          title={title}
          detail={detail + imageNote}
          action={provider !== CLOUD_DOCS_PROVIDER.tencent || document.url
            ? (
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  onClick={() => {
                    void openDocument(provider, document).then(() => toast.dismiss(toastId)).catch((error: unknown) => {
                      toast.error(error instanceof Error
                        ? error.message
                        : '无法打开云文档。', { id: toastId })
                    })
                  }}
                >
                  打开文档
                </Button>
              )
            : null}
        />,
        {
          id: toastId,
          className: CLOUD_DOCS_UPLOAD_TOAST_CLS,
          duration: document.incomplete ? 12_000 : 8_000,
        },
      )
    }
    catch (error) {
      const detail = error instanceof Error
        ? error.message
        : '无法上传 Markdown 附件。'
      toast.error(<UploadNotice title={`上传到 ${label}失败`} detail={detail} />, {
        id: toastId,
        className: CLOUD_DOCS_UPLOAD_TOAST_CLS,
        duration: 12_000,
      })
    }
    finally {
      activeUploads.delete(key)
    }
  }

  return (
    <ContextMenu.Sub>
      <ContextMenu.SubTrigger className={menuItemCls(false)}>
        <CloudUpload aria-hidden="true" className={skin.CloudUpload} />
        上传到云文档
        <ChevronRight aria-hidden="true" className={skin.ChevronRight} />
      </ContextMenu.SubTrigger>
      <ContextMenu.Portal>
        <ContextMenu.SubContent className={MENU_PANEL_CLS} sideOffset={4}>
          {connectedProviders.map(({ id, label, icon }) => (
            <ContextMenu.Item key={id} className={menuItemCls(false)} onSelect={() => void upload(id, label)}>
              <BrandIcon source={icon} className={cn('shrink-0 object-contain', skin.BrandIcon)} />
              {label}
            </ContextMenu.Item>
          ))}
        </ContextMenu.SubContent>
      </ContextMenu.Portal>
    </ContextMenu.Sub>
  )
}
