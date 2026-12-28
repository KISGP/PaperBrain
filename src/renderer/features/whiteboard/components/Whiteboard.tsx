import BoardConflict from '@renderer/components/widget/BoardConflict'
import DocumentRecovery from '@renderer/components/widget/DocumentRecovery'
import ReaderLoading from '@renderer/components/widget/ReaderLoading'
import { useWhiteboardPersistence } from '@renderer/features/whiteboard/hooks/useWhiteboardPersistence'
import { type CanvasSnapshot, type WhiteboardProps } from '@renderer/features/whiteboard/types'
import { ReactFlowProvider } from '@xyflow/react'
import { WhiteboardCanvas } from './WhiteboardCanvas'
import '@xyflow/react/style.css'

/**
 * @description 使用 JSON Canvas 文件格式编辑论文附件白板。
 */
export default function Whiteboard({ paperId, fileName }: WhiteboardProps) {
  const {
    loaded,
    loadError,
    missing,
    disk,
    preview,
    localContent,
    restore,
    resolveConflict,
    nodes,
    edges,
    viewport,
    viewportKey,
    actions,
    canUndo,
    canRedo,
  } = useWhiteboardPersistence({ paperId, fileName })
  if (!loaded)
    return <ReaderLoading label="正在加载白板…" />
  if (loadError) {
    return (
      <div role="alert" className="flex h-full flex-col items-center justify-center gap-2 px-10 text-center">
        <div className="text-base text-text">无法读取白板</div>
        <div className="max-w-xl text-sm wrap-break-word whitespace-pre-wrap text-faint">{loadError}</div>
      </div>
    )
  }

  const ignore = () => {}
  const previewActions: typeof actions = {
    setNodes: ignore,
    setEdges: ignore,
    onNodesChange: ignore,
    onEdgesChange: ignore,
    onViewportChange: ignore,
    changeText: ignore,
    commitTextDraft: ignore,
    getTextDraft: (_, fallback) => fallback,
    recordHistory: ignore,
    undo: ignore,
    redo: ignore,
  }
  const canvas = (scene: CanvasSnapshot) => (
    <ReactFlowProvider>
      <WhiteboardCanvas
        paperId={paperId}
        fileName={fileName}
        nodes={scene.nodes}
        edges={scene.edges}
        viewport={viewport}
        viewportKey={viewportKey}
        {...(scene === preview
          ? previewActions
          : actions)}
        canUndo={canUndo}
        canRedo={canRedo}
      />
    </ReactFlowProvider>
  )
  return (
    <>
      {missing && (
        <DocumentRecovery
          paperId={paperId}
          fileName={fileName}
          content={localContent}
          restored={restore}
        />
      )}
      {!missing && disk !== null && (
        <BoardConflict
          paperId={paperId}
          fileName={fileName}
          disk={disk}
          local={localContent}
          resolve={resolveConflict}
        >
          {preview
            ? canvas(preview)
            : '磁盘文件损坏'}
        </BoardConflict>
      )}
      {canvas({ nodes, edges })}
    </>
  )
}
