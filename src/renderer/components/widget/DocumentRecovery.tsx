import { Button } from '@renderer/components/ui/Button'
import { cn } from '@renderer/lib/cn'
import { FileWarning, X } from 'lucide-react'
import { type ReactNode, useState } from 'react'
import toast from 'react-hot-toast'

export function DocumentNotice({ fileName, message, actions, children, expanded, onDismiss }: {
  fileName: string
  message: string
  actions: ReactNode
  children?: ReactNode
  expanded?: boolean
  onDismiss?: () => void
}) {
  const [closed, setClosed] = useState(false)
  const label = `${fileName} · ${message}`
  if (closed) {
    return (
      <Button
        variant="ghost"
        size="icon-sm"
        className="absolute right-3 bottom-3 z-50 border border-hairline bg-panel shadow-sm"
        title={label}
        aria-label={`查看文件提示：${label}`}
        onClick={() => setClosed(false)}
      >
        <FileWarning />
      </Button>
    )
  }
  return (
    <div className={cn('absolute right-3 bottom-3 z-50 max-w-[calc(100%-1.5rem)] overflow-hidden rounded-lg border border-hairline bg-panel text-text shadow-lg', expanded ? 'left-3' : 'w-80')}>
      <div role="status" className="flex items-start gap-2 p-3">
        <FileWarning className="mt-0.5 size-4 shrink-0 text-muted" />
        <div className="min-w-0 flex-1">
          <div className="truncate text-sm font-medium" title={fileName}>{fileName.split('/').pop()}</div>
          <div className="mt-1 text-xs text-muted">{message}</div>
        </div>
        <Button
          variant="ghost"
          size="icon-xs"
          className="-mt-1 -mr-1"
          aria-label="关闭提示"
          onClick={() => {
            onDismiss?.()
            setClosed(true)
          }}
        >
          <X />
        </Button>
      </div>
      {children}
      <div className="flex flex-wrap justify-end gap-1 px-2 pb-2">{actions}</div>
    </div>
  )
}

export default function DocumentRecovery({ paperId, fileName, content, restored }: {
  paperId: string
  fileName: string
  content: () => string
  restored: (text: string) => void
}) {
  const [busy, setBusy] = useState(false)
  const recover = async (copy: boolean) => {
    if (busy)
      return
    setBusy(true)
    try {
      const text = content()
      const name = await window.api.recoverDocument(paperId, fileName, text, copy)
      if (!copy)
        restored(text)
      toast.success(`已保存至 ${name}`)
    }
    catch (error) {
      toast.error(`恢复失败：${String(error)}`)
    }
    finally {
      setBusy(false)
    }
  }
  return (
    <DocumentNotice
      key={fileName}
      fileName={fileName}
      message="暂时无法读取文件，已保留编辑内容"
      actions={(
        <>
          <Button variant="ghost" size="xs" disabled={busy} onClick={() => void recover(false)}>重建原文件</Button>
          <Button size="xs" disabled={busy} onClick={() => void recover(true)}>另存副本</Button>
        </>
      )}
    />
  )
}
