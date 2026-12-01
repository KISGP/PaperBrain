import type { PDFDocumentProxy } from 'pdfjs-dist/types/src/display/api'
import { FileWarning } from 'lucide-react'
import * as pdfjs from 'pdfjs-dist'
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import { useEffect, useRef, useState } from 'react'
import { useSettledWidth } from '@/lib/useSettledWidth'
import PdfPreviewPage from './PdfPreviewPage'

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl

/**
 * @description LaTeX PDF 预览：由 pdf.js 按可视范围渲染页面，并按预览版本刷新。
 */
export default function LatexPdfPreview({
  paperId,
  workspaceRoot,
  entryFile,
  version,
}: {
  paperId: string
  workspaceRoot: string
  entryFile: string
  version: number
}) {
  const viewportRef = useRef<HTMLDivElement>(null)
  const previewKey = JSON.stringify([
    paperId,
    workspaceRoot,
    entryFile,
    version,
  ])
  const [result, setResult] = useState<{
    key: string
    document: PDFDocumentProxy | null
    error: string
  } | null>(null)
  const width = useSettledWidth(viewportRef, 250)
  const canLoad = version >= 1 && !!entryFile
  const currentResult = result?.key === previewKey
    ? result
    : null
  const previewDocument = canLoad
    ? currentResult?.document ?? null
    : null
  const loading = canLoad && currentResult === null
  const error = currentResult?.error ?? ''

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
        setResult({ key: previewKey, document: next, error: '' })
      })
      .catch((e) => {
        if (alive) {
          setResult({
            key: previewKey,
            document: null,
            error: String((e as Error)?.message ?? e),
          })
        }
      })
    return () => {
      alive = false
      if (loaded)
        void loaded.destroy()
    }
  }, [
    paperId,
    workspaceRoot,
    entryFile,
    version,
    canLoad,
    previewKey,
  ])

  return (
    <div className="flex h-full min-h-0 flex-col bg-panel-soft">
      {previewDocument
        ? (
            <div className="flex h-9 flex-none items-center justify-center gap-2 border-b border-hairline text-sm text-muted">
              <span className="tabular-nums">
                共
                {previewDocument.numPages}
                {' '}
                页
              </span>
            </div>
          )
        : null}
      <div ref={viewportRef} className="min-h-0 flex-1 overflow-auto p-4">
        {previewDocument
          ? (
              <div className="flex min-w-0 flex-col items-center gap-4">
                {Array.from({ length: previewDocument.numPages }, (_, index) => index + 1).map(pageNumber => (
                  <PdfPreviewPage
                    key={`${entryFile}:${version}:${pageNumber}`}
                    document={previewDocument}
                    pageNumber={pageNumber}
                    width={width}
                    maxScale={2}
                    root={viewportRef.current}
                    className="flex min-h-24 flex-col items-center bg-white shadow-md"
                  />
                ))}
              </div>
            )
          : null}
        {!previewDocument
          ? (
              <div className="flex h-full min-h-48 items-center justify-center text-center text-sm text-muted">
                {loading
                  ? '正在加载 PDF…'
                  : error
                    ? (
                        <span className="flex max-w-[28rem] items-center gap-2 text-danger-text">
                          <FileWarning size={16} className="flex-none" />
                          <span>{error}</span>
                        </span>
                      )
                    : version < 1
                      ? '生成 PDF 后将在此处预览'
                      : '等待 PDF 预览'}
              </div>
            )
          : null}
      </div>
      {error && previewDocument
        ? <div className="border-t border-hairline px-3 py-2 text-xs text-danger-text">{error}</div>
        : null}
    </div>
  )
}
