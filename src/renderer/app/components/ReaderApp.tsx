import ErrorBoundary from '@renderer/components/widget/ErrorBoundary'
import ReaderLoading from '@renderer/components/widget/ReaderLoading'
import { docInfoOf } from '@shared/docKey'
import { isCanvasAttachment, isNoteAttachment, isWhiteboardAttachment } from '@shared/lib/attachmentKinds'
import { lazy, Suspense, useEffect, useState } from 'react'

const LatexWorkspace = lazy(() => import('@renderer/features/latex/components/LatexWorkspace'))
const ExcalidrawCanvas = lazy(() => import('@renderer/features/excalidraw/components/ExcalidrawCanvas'))
const MarkdownEditor = lazy(() => import('@renderer/features/markdown/components/MarkdownEditor'))
const PdfReader = lazy(() => import('@renderer/features/pdf/components/PdfReader'))
const Whiteboard = lazy(() => import('@renderer/features/whiteboard/components/Whiteboard'))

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
  const { paperId, fileName } = docInfo
  const workspace = params.has('latexWorkspace')
  const [reload] = useState(() => performance.getEntriesByType('navigation').some(entry => (entry as PerformanceNavigationTiming).type === 'reload'))
  const editable = !workspace && (isNoteAttachment(fileName) || isCanvasAttachment(fileName) || isWhiteboardAttachment(fileName))
  const [revision, setRevision] = useState(0)
  useEffect(() => window.api.on('attachments-changed', ({ payload }) => {
    if (workspace || payload?.paperId !== paperId)
      return
    const move = payload.moves?.find(item => item.from === fileName)
    if (move) {
      const url = new URL(window.location.href)
      url.searchParams.set('doc', `${paperId}::${move.to}`)
      window.history.replaceState(null, '', url)
      setRevision(v => v + 1)
    }
  }), [fileName, paperId, workspace])
  const [owner, setOwner] = useState<boolean | null>(null)
  useEffect(() => {
    if (workspace)
      return
    if (!editable)
      return
    let alive = true
    void window.api.documentState(paperId, fileName, 'clean').then((ok) => {
      if (alive)
        setOwner(ok)
    }).catch((error) => {
      console.error(error)
      if (alive)
        setOwner(false)
    })
    return () => {
      alive = false
      void window.api.documentState(paperId, fileName, 'release')
    }
  }, [editable, workspace, paperId, fileName])
  if (editable && owner === null)
    return <ReaderLoading />
  if (editable && !owner)
    return <div>无法取得编辑权限，请检查已打开的标签。</div>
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
        restoreSelection={params.has('restoreLatexSelection') || reload}
      />
    )
  }
  if (isNoteAttachment(docInfo.fileName)) {
    return <MarkdownEditor paperId={docInfo.paperId} fileName={docInfo.fileName} />
  }
  if (isCanvasAttachment(docInfo.fileName)) {
    return <ExcalidrawCanvas paperId={docInfo.paperId} fileName={docInfo.fileName} />
  }
  if (isWhiteboardAttachment(docInfo.fileName)) {
    return <Whiteboard paperId={docInfo.paperId} fileName={docInfo.fileName} />
  }
  return <PdfReader key={revision} />
}
