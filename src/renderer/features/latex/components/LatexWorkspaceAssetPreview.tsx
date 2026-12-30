import LatexPdfViewport from '@renderer/features/latex/components/LatexPdfViewport'
import { useLatexPdfDocument } from '@renderer/features/latex/hooks/useLatexPdfDocument'
import { getLatexWorkspacePreviewInfo } from '@shared/lib/latexWorkspacePreview'
import { FileWarning } from 'lucide-react'
import { type ReactNode, useCallback, useEffect, useState } from 'react'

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
  const read = useCallback(() => window.api.latexWorkspaceAssetRead(paperId, workspaceRoot, fileName), [paperId, workspaceRoot, fileName])
  const isPdf = previewInfo?.kind === 'pdf'
  const pdf = useLatexPdfDocument(isPdf ? previewKey : null, true, read)
  const [result, setResult] = useState<{ key: string, imageUrl: string, error: string } | null>(null)
  const current = result?.key === previewKey
    ? result
    : null
  const imageUrl = current?.imageUrl ?? ''
  const loading = isPdf
    ? pdf.loading
    : !!previewInfo && !current
  const error = isPdf
    ? pdf.error
    : previewInfo
      ? current?.error
      : '该文件类型不支持预览'

  useEffect(() => {
    if (previewInfo?.kind !== 'image')
      return
    let alive = true
    let objectUrl = ''
    void read()
      .then((bytes) => {
        if (!alive)
          return
        objectUrl = URL.createObjectURL(new Blob([bytes], { type: previewInfo.mimeType }))
        setResult({ key: previewKey, imageUrl: objectUrl, error: '' })
      })
      .catch((reason: unknown) => {
        if (alive) {
          setResult({
            key: previewKey,
            imageUrl: '',
            error: String((reason as Error)?.message ?? reason),
          })
        }
      })
    return () => {
      alive = false
      if (objectUrl)
        URL.revokeObjectURL(objectUrl)
    }
  }, [previewInfo, previewKey, read])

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

  if (isPdf) {
    return (
      <LatexPdfViewport
        key={JSON.stringify([paperId, workspaceRoot, fileName])}
        document={pdf.loading || error
          ? null
          : pdf.document}
        empty={empty}
      />
    )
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
