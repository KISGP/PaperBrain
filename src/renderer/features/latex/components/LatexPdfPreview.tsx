import LatexPdfViewport from '@renderer/features/latex/components/LatexPdfViewport'
import { type PdfPreviewSynctexPoint } from '@renderer/features/latex/components/PdfPreviewPage'
import { FileWarning } from 'lucide-react'
import * as pdfjs from 'pdfjs-dist'
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import { type PDFDocumentProxy } from 'pdfjs-dist/types/src/display/api'
import { type ReactNode, useEffect, useState } from 'react'
import { type LatexCompileViewState } from './LatexDockviewPanels'

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl

function PaperSkeleton({ compiling }: { compiling: boolean }) {
  return (
    <div role="status" className="aspect-210/297 w-full overflow-hidden bg-panel px-[8%] pt-[11%] shadow-md ring-1 ring-hairline">
      <span className="sr-only">{compiling ? '正在编译 PDF' : '正在加载 PDF'}</span>
      <div aria-hidden="true" className="text-muted motion-safe:animate-pulse">
        <div className="mx-auto aspect-26/1 w-4/5 rounded bg-current opacity-25" />
        <div className="mx-auto mt-[3%] aspect-18/1 w-1/3 rounded bg-current opacity-15" />
        <div className="mt-[10%] grid grid-cols-2 gap-[5%]">
          {['left', 'right'].map(column => (
            <div key={column}>
              {column === 'right' && <div className="mb-[6%] aspect-5/3 rounded bg-current opacity-10" />}
              {[1, 2, 3, 4].map(section => (
                <div key={section} className="mb-[9%]">
                  {section === 1 && <div className="mb-[6%] aspect-10/1 w-2/5 rounded bg-current opacity-20" />}
                  {[96, 100, 93, 99, 95, 98, 92, 97, 58].map(width => (
                    <div key={width} className="mb-[3%] rounded-sm bg-current pt-[2.6%] opacity-15" style={{ width: `${width}%` }} />
                  ))}
                </div>
              ))}
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}

/**
 * @description 加载 LaTeX 编译结果，并按预览版本刷新 PDF。
 */
export default function LatexPdfPreview({
  paperId,
  workspaceRoot,
  entryFile,
  compileState,
  version,
  onSynctexEdit,
}: {
  paperId: string
  workspaceRoot: string
  entryFile: string
  compileState: LatexCompileViewState['compileState']
  version: number
  onSynctexEdit?: (point: PdfPreviewSynctexPoint) => void
}) {
  const compiling = compileState === 'compiling'
  const documentKey = JSON.stringify([paperId, workspaceRoot, entryFile])
  const previewKey = JSON.stringify([documentKey, version])
  const [result, setResult] = useState<{
    key: string
    document: PDFDocumentProxy | null
    error: string
  } | null>(null)
  const current = result?.key === previewKey
    ? result
    : null
  const canLoad = version >= 1 && !!entryFile
  const document = canLoad
    ? result?.document ?? null
    : null
  const loading = canLoad && current === null
  const error = current?.error ?? ''
  if (!canLoad && result)
    setResult(null)

  const [firstCompile, setFirstCompile] = useState(false)
  if (compiling && !canLoad && !firstCompile)
    setFirstCompile(true)
  if (firstCompile && (error || (!compiling && !canLoad) || (compiling && canLoad)))
    setFirstCompile(false)

  useEffect(() => () => {
    if (document)
      void document.destroy()
  }, [document])

  useEffect(() => {
    if (!canLoad)
      return
    let alive = true
    void window.api
      .latexPreviewRead(paperId, workspaceRoot, entryFile)
      .then(bytes => pdfjs.getDocument({
        data: new Uint8Array(bytes),
      }).promise)
      .then(async (next) => {
        try {
          await next.getPage(1)
        }
        catch (reason) {
          void next.destroy()
          throw reason
        }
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
          setResult(previous => ({
            key: previewKey,
            document: previous?.document ?? null,
            error: String((reason as Error)?.message ?? reason),
          }))
        }
      })
    return () => {
      alive = false
    }
  }, [
    canLoad,
    entryFile,
    paperId,
    previewKey,
    workspaceRoot,
  ])

  let message: ReactNode = null
  if (loading)
    message = '正在加载 PDF…'
  if (error) {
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
      busy={compiling || loading}
      failure={error || (compileState === 'error' || compileState === 'partial'
        ? '编译出错，请查看编译输出'
        : '')}
      showSuccess={compileState === 'success'}
      initialPlaceholder={firstCompile && !error
        ? <PaperSkeleton compiling={compiling} />
        : null}
      empty={message && (
        <div className="flex h-full min-h-48 items-center justify-center text-center text-sm text-muted">
          {message}
        </div>
      )}
    />
  )
}
