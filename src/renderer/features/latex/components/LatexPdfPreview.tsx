import LatexPdfViewport from '@renderer/features/latex/components/LatexPdfViewport'
import { type PdfPreviewSynctexPoint } from '@renderer/features/latex/components/PdfPreviewPage'
import { logger } from '@renderer/lib/logger'
import { FileWarning } from 'lucide-react'
import * as pdfjs from 'pdfjs-dist'
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import { type PDFDocumentProxy } from 'pdfjs-dist/types/src/display/api'
import { type ReactNode, type Ref, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react'
import { type LatexCompileViewState } from './LatexDockviewPanels'

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl

function PaperSkeleton({ compiling }: { compiling: boolean }) {
  return (
    <div role="status" className="aspect-210/297 w-full overflow-hidden bg-panel px-[8%] pt-[11%] shadow-md ring-1 ring-hairline">
      <span className="sr-only">{compiling ? '正在编译 PDF' : '正在加载 PDF'}</span>
      <div aria-hidden="true" className="text-muted">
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
  visible,
  paperId,
  workspaceRoot,
  entryFile,
  compileState,
  version,
  jumpRef,
  onSynctexEdit,
}: {
  visible: boolean
  paperId: string
  workspaceRoot: string
  entryFile: string
  compileState: LatexCompileViewState['compileState']
  version: number
  jumpRef: Ref<(fileName: string, line: number) => void>
  onSynctexEdit?: (point: PdfPreviewSynctexPoint) => void
}) {
  const compiling = compileState === 'compiling'
  const [result, setResult] = useState<{
    version: number
    document: PDFDocumentProxy | null
    error: string
  } | null>(null)
  const current = result?.version === version
    ? result
    : null
  const canLoad = version >= 1 && !!entryFile
  const document = canLoad
    ? result?.document ?? null
    : null
  const loading = canLoad && current === null
  const error = current?.error ?? ''
  const sequenceRef = useRef(0)
  const [jump, setJump] = useState<{ version: number, point: PdfPreviewSynctexPoint } | null>(null)
  if (jump && (!visible || jump.version !== version))
    setJump(null)
  useLayoutEffect(() => () => {
    sequenceRef.current++
  }, [visible, version])
  useImperativeHandle(jumpRef, () => (fileName, line) => {
    if (!canLoad)
      return
    const request = ++sequenceRef.current
    setJump(null)
    void window.api.latexPreviewSynctexView(paperId, workspaceRoot, entryFile, fileName, line)
      .then((point) => {
        if (point && request === sequenceRef.current)
          setJump({ version, point })
      })
      .catch((reason: unknown) => logger().warn(`大纲定位 PDF 失败：${String(reason)}`))
  }, [
    canLoad,
    entryFile,
    paperId,
    version,
    workspaceRoot,
  ])
  if (!canLoad && result) {
    setResult(null)
  }
  else if (!visible && current?.error) {
    setResult(current.document
      ? { ...current, version: 0 }
      : null)
  }

  useEffect(() => () => {
    if (document)
      void document.destroy().catch((error: unknown) => logger().warn(`释放 PDF 预览失败：${String(error)}`))
  }, [document])

  useEffect(() => {
    if (!canLoad || !visible || current)
      return
    let alive = true
    let task: ReturnType<typeof pdfjs.getDocument> | undefined
    void window.api
      .latexPreviewRead(paperId, workspaceRoot, entryFile)
      .then(async (bytes) => {
        if (!alive)
          return
        task = pdfjs.getDocument({
          data: new Uint8Array(bytes),
        })
        const next = await task.promise
        if (!alive)
          return
        await next.getPage(1)
        if (!alive)
          return
        // 成功后由显示中的文档接管资源，加载任务只负责未完成的请求。
        task = undefined
        setResult({
          version,
          document: next,
          error: '',
        })
      })
      .catch((reason: unknown) => {
        if (alive) {
          logger().warn(`读取 PDF 预览失败：${String(reason)}`)
          setResult(previous => ({
            version,
            document: previous?.document ?? null,
            error: String((reason as Error)?.message ?? reason),
          }))
        }
      })
    return () => {
      alive = false
      void task?.destroy().catch((error: unknown) => logger().warn(`取消 PDF 加载失败：${String(error)}`))
    }
  }, [
    canLoad,
    entryFile,
    paperId,
    current,
    version,
    visible,
    workspaceRoot,
  ])

  let message: ReactNode = null
  if (!canLoad && !compiling) {
    message = compileState === 'error'
      ? '编译失败，请查看编译输出'
      : '编译后在这里预览 PDF'
  }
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
      document={document}
      jump={current && !error
        ? jump?.point
        : undefined}
      onSynctexEdit={onSynctexEdit}
      busy={compiling || loading}
      failure={error || (compileState === 'error' || compileState === 'partial'
        ? '编译出错，请查看编译输出'
        : '')}
      showSuccess={compileState === 'success'}
      initialPlaceholder={(compiling || canLoad) && !error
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
