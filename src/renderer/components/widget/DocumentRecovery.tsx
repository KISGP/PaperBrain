import { useState } from 'react'
import toast from 'react-hot-toast'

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
    <div role="alert" className="fixed inset-x-3 top-3 z-50 flex gap-4 rounded border bg-panel p-3 shadow-lg">
      <span className="mr-auto">
        {fileName}
        {' '}
        无法读取，已保留编辑内容
      </span>
      <button disabled={busy} onClick={() => void recover(true)}>另存副本</button>
      <button disabled={busy} onClick={() => void recover(false)}>重建原文件</button>
    </div>
  )
}
