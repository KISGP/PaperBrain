import LatexPdfViewport, { type LatexPreviewPosition } from '@renderer/features/latex/components/LatexPdfViewport'
import { type PdfPreviewSynctexPoint } from '@renderer/features/latex/components/PdfPreviewPage'
import { useLatexPdfDocument } from '@renderer/features/latex/hooks/useLatexPdfDocument'
import { cn } from '@renderer/lib/cn'
import { logger } from '@renderer/lib/logger'
import { LatexPdfPreview as skin } from '@renderer/themes/parts/latex'
import { FileWarning } from 'lucide-react'
import { type ReactNode, type Ref, type RefObject, useCallback, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react'
import { type LatexCompileViewState } from './LatexDockviewPanels'

function PaperSkeleton({ compiling }: { compiling: boolean }) {
  return (
    <div role="status" className={cn('aspect-210/297 w-full overflow-hidden', skin.panel)}>
      <span className="sr-only">{compiling ? '正在编译 PDF' : '正在加载 PDF'}</span>
      <div aria-hidden="true" className={skin.secondary}>
        <div className={cn('aspect-26/1 w-4/5', skin.divBgCurrent)} />
        <div className={cn('aspect-18/1 w-1/3', skin.divBgCurrent2)} />
        <div className={cn('grid grid-cols-2', skin.container)}>
          {['left', 'right'].map(column => (
            <div key={column}>
              {column === 'right' && <div className={cn('aspect-5/3', skin.divBgCurrent3)} />}
              {[1, 2, 3, 4].map(section => (
                <div key={section} className={skin.container2}>
                  {section === 1 && <div className={cn('aspect-10/1 w-2/5', skin.divBgCurrent4)} />}
                  {[96, 100, 93, 99, 95, 98, 92, 97, 58].map(width => (
                    <div key={width} className={skin.container3} style={{ width: `${width}%` }} />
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
  positionRef,
  documentKey,
  jumpRef,
  transitionFocus,
  onSynctexEdit,
}: {
  visible: boolean
  paperId: string
  workspaceRoot: string
  entryFile: string
  compileState: LatexCompileViewState['compileState']
  version: number
  positionRef: RefObject<LatexPreviewPosition | null>
  documentKey: string
  jumpRef: Ref<(fileName: string, line: number) => void>
  transitionFocus: (update: () => void) => void
  onSynctexEdit?: (point: PdfPreviewSynctexPoint) => void
}) {
  const compiling = compileState === 'compiling'
  const canLoad = version >= 1 && !!entryFile
  const read = useCallback(() => window.api.latexPreviewRead(paperId, workspaceRoot, entryFile), [paperId, workspaceRoot, entryFile])
  const { document, loading, error } = useLatexPdfDocument(canLoad
    ? String(version)
    : null, visible, read)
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

  let message: ReactNode = null
  if (!canLoad && !compiling) {
    message = compileState === 'error'
      ? '编译失败，请查看编译输出'
      : '编译后在这里预览 PDF'
  }
  if (error) {
    message = (
      <span className={cn('flex max-w-md items-center', skin.spanTextDangerText)}>
        <FileWarning size={16} className="flex-none" />
        <span>{error}</span>
      </span>
    )
  }

  return (
    <LatexPdfViewport
      positionRef={positionRef}
      documentKey={documentKey}
      transitionFocus={transitionFocus}
      document={document}
      jump={!loading && !error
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
        <div className={cn('flex h-full min-h-48 items-center justify-center text-center', skin.secondary2)}>
          {message}
        </div>
      )}
    />
  )
}
