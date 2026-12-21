import LatexPdfViewport from '@renderer/features/latex/components/LatexPdfViewport'
import { type PdfPreviewSynctexPoint } from '@renderer/features/latex/components/PdfPreviewPage'
import { FileWarning } from 'lucide-react'
import * as pdfjs from 'pdfjs-dist'
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import { type PDFDocumentProxy } from 'pdfjs-dist/types/src/display/api'
import { type ReactNode, useEffect, useState } from 'react'

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl

/**
 * @description 加载 LaTeX 编译结果，并按预览版本刷新 PDF。
 */
export default function LatexPdfPreview({
  paperId,
  workspaceRoot,
  entryFile,
  version,
  onSynctexEdit,
}: {
  paperId: string
  workspaceRoot: string
  entryFile: string
  version: number
  onSynctexEdit?: (point: PdfPreviewSynctexPoint) => void
}) {
  // 编译期间入口暂时清空，保留上次入口以维持同一 PDF 的缩放状态。
  const [lastEntry, setLastEntry] = useState(entryFile)
  if (entryFile && entryFile !== lastEntry)
    setLastEntry(entryFile)
  const documentKey = JSON.stringify([paperId, workspaceRoot, entryFile || lastEntry])
  const previewKey = JSON.stringify([documentKey, entryFile, version])
  const [result, setResult] = useState<{
    key: string
    document: PDFDocumentProxy | null
    error: string
  } | null>(null)
  const [seenKey, setSeenKey] = useState(previewKey)
  if (seenKey !== previewKey) {
    setSeenKey(previewKey)
    setResult(null)
  }
  const current = result?.key === previewKey
    ? result
    : null
  const canLoad = version >= 1 && !!entryFile
  const document = current?.document ?? null
  const loading = canLoad && current === null
  const error = current?.error ?? ''

  useEffect(() => {
    if (!canLoad)
      return
    let alive = true
    let loaded: PDFDocumentProxy | null = null
    void window.api
      .latexPreviewRead(paperId, workspaceRoot, entryFile)
      .then(bytes => pdfjs.getDocument({
        data: new Uint8Array(bytes),
      }).promise)
      .then((next) => {
        loaded = next
        if (!alive) {
          void next.destroy()
          return
        }
        setResult({
          key: previewKey,
          document: next,
          error: '',
        })
      })
      .catch((reason: unknown) => {
        if (alive) {
          setResult({
            key: previewKey,
            document: null,
            error: String((reason as Error)?.message ?? reason),
          })
        }
      })
    return () => {
      alive = false
      if (loaded)
        void loaded.destroy()
    }
  }, [
    canLoad,
    entryFile,
    paperId,
    previewKey,
    workspaceRoot,
  ])

  let message: ReactNode = '等待 PDF 预览'
  if (!entryFile || version < 1)
    message = '生成 PDF 后将在此处预览'
  if (loading) {
    message = '正在加载 PDF…'
  }
  else if (error) {
    message = (
      <span className="flex max-w-md items-center gap-2 text-danger-text">
        <FileWarning size={16} className="flex-none" />
        <span>{error}</span>
      </span>
    )
  }

  return (
    <LatexPdfViewport
      key={documentKey}
      document={document}
      onSynctexEdit={onSynctexEdit}
      empty={(
        <div className="flex h-full min-h-48 items-center justify-center text-center text-sm text-muted">
          {message}
        </div>
      )}
    />
  )
}
