import { cn } from '@renderer/lib/cn'
import { BoardConflict as skin } from '@renderer/themes/parts/components'
import { type ReactNode, useState } from 'react'
import toast from 'react-hot-toast'

export default function BoardConflict({ paperId, fileName, disk, local, children, resolve }: {
  paperId: string
  fileName: string
  disk: string
  local: () => string
  children: ReactNode
  resolve: (keep: boolean) => void
}) {
  const [preview, setPreview] = useState(false)
  const [busy, setBusy] = useState(false)
  return (
    <div className={cn('fixed inset-x-3 top-3 z-50', skin.panel)}>
      <div className={cn('flex flex-wrap items-center', skin.container)}>
        <span className={skin.label}>画布已在外部修改，自动保存已暂停</span>
        <button onClick={() => setPreview(!preview)}>{preview ? '查看本地草稿' : '预览磁盘版本'}</button>
        <button
          disabled={busy}
          onClick={() => {
            void (async () => {
              setBusy(true)
              try {
                const name = await window.api.recoverDocument(paperId, fileName, preview
                  ? disk
                  : local(), true)
                toast.success(`已另存为 ${name}`)
              }
              catch (error) {
                toast.error(`另存失败：${String(error)}`)
              }
              finally {
                setBusy(false)
              }
            })()
          }}
        >
          {preview ? '另存磁盘版本' : '另存本地草稿'}
        </button>
        <button disabled={busy} onClick={() => resolve(true)}>保留我的修改</button>
        <button disabled={busy} onClick={() => resolve(false)}>使用磁盘版本</button>
      </div>
      {preview && <div inert className="relative h-[70vh] overflow-hidden">{children}</div>}
    </div>
  )
}
