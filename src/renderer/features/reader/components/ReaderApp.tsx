import ErrorBoundary from '@renderer/components/widget/ErrorBoundary'
import ReaderLoading from '@renderer/features/reader/components/ReaderLoading'
import { docInfoOf } from '@shared/docKey'
import { isCanvasAttachment, isNoteAttachment, isWhiteboardAttachment } from '@shared/lib/attachmentKinds'
import { lazy, Suspense } from 'react'

const LatexWorkspace = lazy(() => import('@renderer/features/latex/components/LatexWorkspace'))
const ReaderExcalidraw = lazy(() => import('@renderer/features/reader/components/ReaderExcalidraw'))
const ReaderMarkdown = lazy(() => import('@renderer/features/reader/components/ReaderMarkdown'))
const ReaderPdf = lazy(() => import('@renderer/features/reader/components/ReaderPdf'))
const ReaderWhiteboard = lazy(() => import('@renderer/features/reader/components/ReaderWhiteboard'))

/**
 * @description 阅读窗入口：按工作区参数和文件扩展名选择附件编辑器、预览或 PDF 阅读器。
 */
export default function ReaderApp() {
  return (
    <ErrorBoundary>
      <Suspense fallback={<ReaderLoading />}>
        <ReaderDocument />
      </Suspense>
    </ErrorBoundary>
  )
}

function ReaderDocument() {
  const docInfo = docInfoOf(window.location.search)
  const params = new URLSearchParams(window.location.search)
  if (params.has('latexWorkspace')) {
    const workspaceRoot = params.get('latexWorkspace') ?? ''
    const activeFile = workspaceRoot
      ? docInfo.fileName.slice(workspaceRoot.length + 1)
      : docInfo.fileName
    return (
      <LatexWorkspace
        paperId={docInfo.paperId}
        workspaceRoot={workspaceRoot}
        initialFile={activeFile}
      />
    )
  }
  if (isNoteAttachment(docInfo.fileName)) {
    return <ReaderMarkdown paperId={docInfo.paperId} fileName={docInfo.fileName} />
  }
  if (isCanvasAttachment(docInfo.fileName)) {
    return <ReaderExcalidraw paperId={docInfo.paperId} fileName={docInfo.fileName} />
  }
  if (isWhiteboardAttachment(docInfo.fileName)) {
    return <ReaderWhiteboard paperId={docInfo.paperId} fileName={docInfo.fileName} />
  }
  return <ReaderPdf />
}
