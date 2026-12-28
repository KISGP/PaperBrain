import { AUTOSAVE_MS, MAX_SAVE_RETRY_MS, SAVE_ERROR_TOAST_ID } from '@renderer/features/whiteboard/lib/constants'
import { parseCanvasDocument, serializeCanvasDocument } from '@renderer/features/whiteboard/lib/document'
import { getStoredViewport } from '@renderer/features/whiteboard/lib/preferences'
import { type CanvasSnapshot, type WhiteboardEdge, type WhiteboardNode, type WhiteboardProps, type WhiteboardTextDraft } from '@renderer/features/whiteboard/types'
import { reportDocumentState, watchDocument } from '@renderer/lib/documentService'
import { logger } from '@renderer/lib/logger'
import { useEdgesState, useNodesState, type Viewport } from '@xyflow/react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import toast from 'react-hot-toast'
import { useWhiteboardHistory } from './useWhiteboardHistory'

/**
 * @description 管理白板文档、草稿保存和外部文件冲突。
 */
export function useWhiteboardPersistence({ paperId, fileName }: WhiteboardProps) {
  const [nodes, setNodes, onNodesChange] = useNodesState<WhiteboardNode>([])
  const [edges, setEdges, onEdgesChange] = useEdgesState<WhiteboardEdge>([])
  const [viewport, setViewport] = useState<Viewport>({ x: 0, y: 0, zoom: 1 })
  const [loaded, setLoaded] = useState(false)
  const [loadError, setLoadError] = useState('')
  const nodesRef = useRef(nodes)
  const edgesRef = useRef(edges)
  const textDraftRef = useRef<WhiteboardTextDraft | null>(null)
  const textDraftRevisionRef = useRef(0)
  const { recordHistory, undo, redo, canUndo, canRedo, clearHistory } = useWhiteboardHistory(nodesRef, edgesRef, setNodes, setEdges)
  const diskBaseRef = useRef('')
  const conflictRef = useRef<string | null>(null)
  const [missing, setMissing] = useState(false)
  const missingRef = useRef(false)
  const [disk, setDisk] = useState<string | null>(null)
  const [preview, setPreview] = useState<CanvasSnapshot | null>(null)
  const readSequenceRef = useRef(0)
  const showConflict = useCallback((content: string) => {
    conflictRef.current = content
    setDisk(content)
    try {
      setPreview(parseCanvasDocument(content, fileName))
    }
    catch (error) {
      setPreview(null)
      logger().error('[canvas] 无法预览外部版本', error)
    }
  }, [fileName])
  const saveRef = useRef({
    snapshot: null as CanvasSnapshot | null,
    content: '',
    writing: null as Promise<boolean> | null,
    retryDelay: 0,
    draftRevision: 0,
  })
  const mountedRef = useRef(false)
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const flushRef = useRef<(drain?: boolean) => Promise<boolean>>(() => Promise.resolve(true))
  const viewportKey = `pb:canvas-view:${encodeURIComponent(`${paperId}:${fileName}`)}`
  nodesRef.current = nodes
  edgesRef.current = edges

  const hasPendingChanges = useCallback(() => {
    const { snapshot, retryDelay } = saveRef.current
    const draft = textDraftRef.current
    return snapshot !== null && (
      retryDelay > 0
      || snapshot.nodes !== nodesRef.current
      || snapshot.edges !== edgesRef.current
      || (draft !== null && draft.revision !== saveRef.current.draftRevision)
    )
  }, [])

  const clearSaveTimer = useCallback(() => {
    if (saveTimerRef.current !== null)
      clearTimeout(saveTimerRef.current)
    saveTimerRef.current = null
  }, [])

  const scheduleSave = useCallback((delay: number) => {
    clearSaveTimer()
    saveTimerRef.current = setTimeout(() => void flushRef.current(), delay)
  }, [clearSaveTimer])

  const updateTextDraft = useCallback((id: string, text: string) => {
    const current = textDraftRef.current
    if (current?.id === id && current.text === text)
      return
    textDraftRef.current = {
      id,
      text,
      revision: ++textDraftRevisionRef.current,
    }
    scheduleSave(AUTOSAVE_MS)
  }, [scheduleSave])

  const commitTextDraft = useCallback((id: string) => {
    const draft = textDraftRef.current
    if (!draft || draft.id !== id)
      return
    textDraftRef.current = null
    const currentNode = nodesRef.current.find(node => node.id === id && node.type === 'text')
    if (!currentNode || currentNode.data.text === draft.text)
      return
    const nextNodes = nodesRef.current.map((node) => {
      if (node.id !== id)
        return node
      return {
        ...node,
        data: { ...node.data, text: draft.text },
      }
    })
    nodesRef.current = nextNodes
    setNodes(nextNodes)
  }, [setNodes])

  const getTextDraft = useCallback((id: string, fallback: string) => {
    const draft = textDraftRef.current
    return draft?.id === id
      ? draft.text
      : fallback
  }, [])

  const flush = useCallback(async (drain = false): Promise<boolean> => {
    const save = saveRef.current
    while (true) {
      clearSaveTimer()
      if (missingRef.current || conflictRef.current !== null)
        return false
      if (!save.writing) {
        if (!hasPendingChanges())
          return true
        const snapshot = { nodes: nodesRef.current, edges: edgesRef.current }
        const draft = textDraftRef.current
        const serializedNodes = draft
          ? snapshot.nodes.map((node) => {
              if (node.id !== draft.id)
                return node
              return {
                ...node,
                data: { ...node.data, text: draft.text },
              }
            })
          : snapshot.nodes
        save.writing = Promise.resolve()
          .then(async () => {
            const content = serializeCanvasDocument(serializedNodes, snapshot.edges, fileName)
            if (save.retryDelay > 0 || content !== save.content) {
              readSequenceRef.current++
              const result = await window.api.writeText(paperId, fileName, content, diskBaseRef.current)
              if (!result.ok) {
                showConflict(result.latestContent)
                return false
              }
              diskBaseRef.current = content
            }
            save.snapshot = snapshot
            save.content = content
            if (draft)
              save.draftRevision = draft.revision
            if (save.retryDelay > 0)
              toast.dismiss(SAVE_ERROR_TOAST_ID)
            save.retryDelay = 0
            return true
          })
          .catch((error: unknown) => {
            if (save.retryDelay === 0) {
              const detail = error instanceof Error
                ? error.message
                : String(error)
              logger().error(`[canvas] 白板保存失败 ${fileName}: ${detail}`)
              toast.error(`白板保存失败，正在重试：${detail}`, { id: SAVE_ERROR_TOAST_ID, duration: Infinity })
            }
            save.retryDelay = Math.min(Math.max(AUTOSAVE_MS, save.retryDelay) * 2, MAX_SAVE_RETRY_MS)
            return false
          })
          .finally(() => {
            save.writing = null
            if (!hasPendingChanges())
              reportDocumentState(paperId, fileName, 'clean')
            if (mountedRef.current && conflictRef.current === null && hasPendingChanges() && (save.retryDelay > 0 || saveTimerRef.current === null))
              scheduleSave(save.retryDelay || AUTOSAVE_MS)
          })
      }
      const saved = await save.writing
      if (!saved || !drain)
        return saved
    }
  }, [
    clearSaveTimer,
    fileName,
    hasPendingChanges,
    paperId,
    scheduleSave,
    showConflict,
  ])
  flushRef.current = flush

  useEffect(() => {
    if (hasPendingChanges()) {
      reportDocumentState(paperId, fileName, 'dirty')
      return
    }
    let active = true
    void window.api.readText(paperId, fileName)
      .then((content) => {
        const document = parseCanvasDocument(content, fileName)
        if (!active)
          return
        diskBaseRef.current = content
        saveRef.current.content = serializeCanvasDocument(document.nodes, document.edges, fileName)
        saveRef.current.snapshot = document
        saveRef.current.draftRevision = textDraftRevisionRef.current
        nodesRef.current = document.nodes
        edgesRef.current = document.edges
        setNodes(document.nodes)
        setEdges(document.edges)
        setViewport(getStoredViewport(viewportKey) ?? { x: 0, y: 0, zoom: 1 })
        setLoaded(true)
        window.api.emit('reader-page-ready', {})
      })
      .catch((error: unknown) => {
        if (!active)
          return
        const detail = error instanceof Error
          ? error.message
          : String(error)
        logger().error(`[canvas] 白板读取失败 ${fileName}: ${detail}`)
        setLoadError(detail)
        setLoaded(true)
      })
    return () => {
      active = false
    }
  }, [
    fileName,
    paperId,
    setEdges,
    setNodes,
    hasPendingChanges,
    viewportKey,
  ])

  const acceptDisk = useCallback((content: string) => {
    const next = parseCanvasDocument(content, fileName)
    diskBaseRef.current = content
    textDraftRef.current = null
    saveRef.current.snapshot = next
    saveRef.current.retryDelay = 0
    saveRef.current.content = serializeCanvasDocument(next.nodes, next.edges, fileName)
    nodesRef.current = next.nodes
    edgesRef.current = next.edges
    clearHistory()
    setNodes(next.nodes)
    setEdges(next.edges)
    reportDocumentState(paperId, fileName, 'clean')
  }, [
    clearHistory,
    fileName,
    paperId,
    setNodes,
    setEdges,
  ])

  useEffect(() => {
    if (!loaded || loadError)
      return
    let active = true
    const refresh = async () => {
      await saveRef.current.writing
      const token = ++readSequenceRef.current
      try {
        const content = await window.api.readText(paperId, fileName)
        if (!active || token !== readSequenceRef.current)
          return
        missingRef.current = false
        setMissing(false)
        if (content === diskBaseRef.current)
          return
        if (hasPendingChanges() || saveRef.current.writing)
          showConflict(content)
        else
          acceptDisk(content)
      }
      catch (error) {
        if (!active || token !== readSequenceRef.current)
          return
        missingRef.current = true
        setMissing(true)
        logger().error('[canvas] 重读白板失败', error)
        toast.error('无法读取白板，已保留当前内容')
      }
    }
    const stop = watchDocument(paperId, fileName, () => void refresh())
    return () => {
      active = false
      stop()
    }
  }, [
    loaded,
    loadError,
    paperId,
    fileName,
    acceptDisk,
    hasPendingChanges,
    showConflict,
  ])

  useEffect(() => {
    const draft = textDraftRef.current
    if (draft && !nodes.some(node => node.id === draft.id))
      textDraftRef.current = null
  }, [nodes])

  useEffect(() => {
    if (hasPendingChanges() && saveRef.current.retryDelay === 0) {
      reportDocumentState(paperId, fileName, 'dirty')
      scheduleSave(AUTOSAVE_MS)
    }
  }, [
    paperId,
    fileName,
    edges,
    hasPendingChanges,
    nodes,
    scheduleSave,
  ])

  useEffect(() => {
    mountedRef.current = true
    const flushOnHide = () => {
      if (saveRef.current.retryDelay === 0)
        void flushRef.current(true)
    }
    const flushOnVisibility = () => {
      if (document.visibilityState === 'hidden')
        flushOnHide()
    }
    const stopClose = window.api.on('doc-close-request', ({ payload }) => {
      // 线标签在失焦时提交，须等节点和连线状态更新后才能取保存快照。
      // eslint-disable-next-line react/dom-no-flush-sync
      flushSync(() => {
        if (document.activeElement instanceof HTMLElement)
          document.activeElement.blur()
      })
      void flushRef.current(true).then((saved) => {
        window.api.emit('doc-close-response', { requestId: payload.requestId, saved })
      })
    })
    window.api.emit('doc-close-ready')
    window.addEventListener('blur', flushOnHide)
    window.addEventListener('pagehide', flushOnHide)
    document.addEventListener('visibilitychange', flushOnVisibility)
    return () => {
      mountedRef.current = false
      stopClose()
      window.removeEventListener('blur', flushOnHide)
      window.removeEventListener('pagehide', flushOnHide)
      document.removeEventListener('visibilitychange', flushOnVisibility)
      clearSaveTimer()
      flushOnHide()
    }
  }, [clearSaveTimer])

  const saveViewport = useCallback((nextViewport: Viewport) => {
    setViewport(nextViewport)
    try {
      localStorage.setItem(viewportKey, JSON.stringify(nextViewport))
    }
    catch (error) {
      logger().warn('[canvas] 无法保存画布视口', error)
    }
  }, [viewportKey])

  const localContent = () => serializeCanvasDocument(nodesRef.current.map(node => node.id === textDraftRef.current?.id
    ? {
        ...node,
        data: { ...node.data, text: textDraftRef.current.text },
      }
    : node), edgesRef.current, fileName)
  const restore = (content: string) => {
    missingRef.current = false
    setMissing(false)
    diskBaseRef.current = content
    void flush(true)
  }
  const resolveConflict = (keep: boolean) => {
    if (disk === null)
      return
    if (!keep && !preview) {
      toast.error('无法载入损坏的白板')
      return
    }
    conflictRef.current = null
    setDisk(null)
    if (keep) {
      diskBaseRef.current = disk
      saveRef.current.content = disk
      void flush(true)
    }
    else {
      acceptDisk(disk)
    }
  }

  return {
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
    canUndo,
    canRedo,
    actions: {
      setNodes,
      setEdges,
      onNodesChange,
      onEdgesChange,
      onViewportChange: saveViewport,
      changeText: updateTextDraft,
      commitTextDraft,
      getTextDraft,
      recordHistory,
      undo,
      redo,
    },
  }
}
