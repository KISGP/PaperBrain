import type { PDFDocumentProxy } from 'pdfjs-dist/types/src/display/api'
import PdfPreviewPage from '@renderer/features/latex/components/PdfPreviewPage'
import { useSettledWidth } from '@renderer/lib/useSettledWidth'
import { getLatexWorkspacePreviewInfo } from '@shared/lib/latexWorkspacePreview'
import { FileWarning } from 'lucide-react'
import * as pdfjs from 'pdfjs-dist'
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import { useEffect, useRef, useState } from 'react'

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl

export default function LatexWorkspaceAssetPreview({
  paperId,
  workspaceRoot,
  fileName,
  refreshKey,
}: {
  paperId: string
  workspaceRoot: string
  fileName: string
  refreshKey: number
}) {
  const previewInfo = getLatexWorkspacePreviewInfo(fileName)
  const viewportRef = useRef<HTMLDivElement>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const previewKey = JSON.stringify([
    paperId,
    workspaceRoot,
    fileName,
    refreshKey,
  ])
  const width = useSettledWidth(viewportRef, 250)
  const [result, setResult] = useState<{
    key: string
    imageUrl: string
    document: PDFDocumentProxy | null
    error: string
  } | null>(null)
  const currentResult = result?.key === previewKey
    ? result
    : null
  const imageUrl = currentResult?.imageUrl ?? ''
  const document = currentResult?.document ?? null
  const loading = !!previewInfo && currentResult === null
  const error = previewInfo
    ? currentResult?.error ?? ''
    : '该文件类型不支持预览'

  useEffect(() => {
    if (!previewInfo)
      return
    let alive = true
    let objectUrl = ''
    let loadedDocument: PDFDocumentProxy | null = null
    void window.api
      .latexWorkspaceAssetRead(paperId, workspaceRoot, fileName)
      .then(async (bytes) => {
        if (previewInfo.kind === 'image') {
          objectUrl = URL.createObjectURL(new Blob([bytes], { type: previewInfo.mimeType }))
          if (!alive) {
            URL.revokeObjectURL(objectUrl)
            return
          }
          setResult({
            key: previewKey,
            imageUrl: objectUrl,
            document: null,
            error: '',
          })
          return
        }
        const nextDocument = await pdfjs.getDocument({
          data: new Uint8Array(bytes),
        }).promise
        loadedDocument = nextDocument
        if (!alive) {
          await nextDocument.destroy()
          return
        }
        setResult({
          key: previewKey,
          imageUrl: '',
          document: nextDocument,
          error: '',
        })
      })
      .catch((reason: unknown) => {
        if (alive) {
          setResult({
            key: previewKey,
            imageUrl: '',
            document: null,
            error: String((reason as Error)?.message ?? reason),
          })
        }
      })
    return () => {
      alive = false
      if (objectUrl)
        URL.revokeObjectURL(objectUrl)
      if (loadedDocument)
        void loadedDocument.destroy()
    }
  }, [
    fileName,
    paperId,
    previewInfo,
    previewKey,
    refreshKey,
    workspaceRoot,
  ])

  return (
    <div ref={viewportRef} className="flex h-full min-h-0 flex-col overflow-hidden bg-panel-soft">
      <div ref={scrollRef} className="min-h-0 flex-1 overflow-auto p-4">
        {imageUrl
          ? (
              <div className="flex h-full min-h-0 items-center justify-center">
                <img
                  src={imageUrl}
                  alt={fileName}
                  className="max-h-full max-w-full object-contain"
                  onError={() => {
                    URL.revokeObjectURL(imageUrl)
                    setResult(previous => previous?.key === previewKey
                      ? { ...previous, imageUrl: '', error: '无法解码图片文件' }
                      : previous)
                  }}
                />
              </div>
            )
          : null}
        {document
          ? (
              <div className="flex min-w-0 flex-col items-center gap-4">
                {Array.from({ length: document.numPages }, (_, index) => index + 1).map(pageNumber => (
                  <PdfPreviewPage
                    key={`${paperId}:${workspaceRoot}:${fileName}:${refreshKey}:${pageNumber}`}
                    document={document}
                    pageNumber={pageNumber}
                    width={Math.max(0, width - 32)}
                    maxScale={1}
                    root={scrollRef.current}
                    className="flex min-h-24 items-center justify-center bg-white shadow-md"
                  />
                ))}
              </div>
            )
          : null}
        {!imageUrl && !document
          ? (
              <div className="flex h-full min-h-48 items-center justify-center text-center text-sm text-muted">
                {loading
                  ? '正在加载预览…'
                  : error
                    ? (
                        <span className="flex max-w-md items-center gap-2 text-danger-text">
                          <FileWarning size={16} className="flex-none" />
                          <span>{error}</span>
                        </span>
                      )
                    : '无法显示预览'}
              </div>
            )
          : null}
      </div>
    </div>
  )
}
