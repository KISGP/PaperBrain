import type { PDFDocumentProxy } from 'pdfjs-dist/types/src/display/api'
import type { PdfPreviewSynctexPoint } from './PdfPreviewPage'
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
  onSynctexEdit,
}: {
  paperId: string
  workspaceRoot: string
  entryFile: string
  version: number
  onSynctexEdit?: (point: PdfPreviewSynctexPoint) => void
}) {
  const viewportRef = useRef<HTMLDivElement>(null)
  const previewKey = JSON.stringify([
    paperId,
    workspaceRoot,
    entryFile,
    version,
  ])
  const [result, setResult] = useState<{
    document: PDFDocumentProxy | null
    error: string
  } | null>(null)
  // previewVersion 每轮编译归零后从 1 重计，previewKey 会在不同编译间重复出现；以 seenKey
  // 记录上一渲染见过的 key，key 一变化就在渲染期作废旧结果，避免已销毁的文档被当成当前预览复用
  const [seenKey, setSeenKey] = useState(previewKey)
  if (seenKey !== previewKey) {
    setSeenKey(previewKey)
    setResult(null)
  }
  const width = useSettledWidth(viewportRef, 250)
  const canLoad = version >= 1 && !!entryFile
  const previewDocument = canLoad
    ? result?.document ?? null
    : null
  const loading = canLoad && result === null
  const error = result?.error ?? ''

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
        setResult({ document: next, error: '' })
      })
      .catch((e) => {
        if (alive) {
          setResult({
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
    canLoad,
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
                    onSynctexEdit={onSynctexEdit}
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
