import LatexPdfViewport from '@renderer/features/latex/components/LatexPdfViewport'
import { getLatexWorkspacePreviewInfo } from '@shared/lib/latexWorkspacePreview'
import { FileWarning } from 'lucide-react'
import * as pdfjs from 'pdfjs-dist'
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import { type PDFDocumentProxy } from 'pdfjs-dist/types/src/display/api'
import { type ReactNode, useEffect, useState } from 'react'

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
  const previewKey = JSON.stringify([
    paperId,
    workspaceRoot,
    fileName,
    refreshKey,
  ])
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

  let message: ReactNode = '无法显示预览'
  if (loading) {
    message = '正在加载预览…'
  }
  else if (error) {
    message = (
      <span className="flex max-w-md items-center gap-2 text-danger-text">
        <FileWarning size={16} className="flex-none" />
        <span>{error}</span>
      </span>
    )
  }
  const empty = (
    <div className="flex h-full min-h-48 items-center justify-center text-center text-sm text-muted">
      {message}
    </div>
  )

  if (previewInfo?.kind === 'pdf') {
    return <LatexPdfViewport key={JSON.stringify([paperId, workspaceRoot, fileName])} document={document} empty={empty} />
  }

  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden bg-panel-soft">
      <div className="min-h-0 flex-1 overflow-auto p-4">
        {imageUrl
          ? (
              <div className="flex h-full min-h-0 items-center justify-center">
                <img
                  src={imageUrl}
                  alt={fileName}
                  className="max-h-full max-w-full object-contain"
                  onError={() => {
                    URL.revokeObjectURL(imageUrl)
                    setResult((previous) => {
                      if (previous?.key !== previewKey)
                        return previous
                      return { ...previous, imageUrl: '', error: '无法解码图片文件' }
                    })
                  }}
                />
              </div>
            )
          : null}
        {!imageUrl && empty}
      </div>
    </div>
  )
}
