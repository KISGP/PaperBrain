import ErrorBoundary from '@renderer/components/widget/ErrorBoundary'
import ReaderExcalidraw from '@renderer/features/reader/components/ReaderExcalidraw'
import ReaderLoading from '@renderer/features/reader/components/ReaderLoading'
import ReaderMarkdown from '@renderer/features/reader/components/ReaderMarkdown'
import ReaderPdf from '@renderer/features/reader/components/ReaderPdf'
import { docInfoOf } from '@shared/docKey'
import { isCanvasAttachment, isNoteAttachment, isWhiteboardAttachment } from '@shared/lib/attachmentKinds'
import { lazy, Suspense } from 'react'

const LatexWorkspace = lazy(() => import('@renderer/features/latex/components/LatexWorkspace'))
const ReaderWhiteboard = lazy(() => import('@renderer/features/reader/components/ReaderWhiteboard'))
/**
 * @description 阅读窗入口：按工作区参数和文件扩展名选择附件编辑器、预览或 PDF 阅读器。
 */
export default function ReaderApp() {
  const docInfo = docInfoOf(window.location.search)
  const params = new URLSearchParams(window.location.search)
  if (params.has('latexWorkspace')) {
    const workspaceRoot = params.get('latexWorkspace') ?? ''
    const activeFile = workspaceRoot
      ? docInfo.fileName.slice(workspaceRoot.length + 1)
      : docInfo.fileName
    return (
      <ErrorBoundary>
        <Suspense fallback={<ReaderLoading label="正在加载 LaTeX 编辑器…" />}>
          <LatexWorkspace
            paperId={docInfo.paperId}
            workspaceRoot={workspaceRoot}
            initialFile={activeFile}
          />
        </Suspense>
      </ErrorBoundary>
    )
  }
  if (isNoteAttachment(docInfo.fileName)) {
    return <ReaderMarkdown paperId={docInfo.paperId} fileName={docInfo.fileName} />
  }
  if (isCanvasAttachment(docInfo.fileName)) {
    return <ReaderExcalidraw paperId={docInfo.paperId} fileName={docInfo.fileName} />
  }
  if (isWhiteboardAttachment(docInfo.fileName)) {
    return (
      <ErrorBoundary>
        <Suspense fallback={<ReaderLoading label="正在加载白板…" />}>
          <ReaderWhiteboard paperId={docInfo.paperId} fileName={docInfo.fileName} />
        </Suspense>
      </ErrorBoundary>
    )
  }
  return <ReaderPdf />
}
