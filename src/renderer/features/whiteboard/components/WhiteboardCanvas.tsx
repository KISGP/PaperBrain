import * as DropdownMenu from '@radix-ui/react-dropdown-menu'
import Select from '@renderer/components/ui/Select'
import { WhiteboardActionsContext, WhiteboardSelectionToolbarContext, type WhiteboardSelectionToolbarContextValue } from '@renderer/features/whiteboard/context'
import { useWhiteboardAlignment } from '@renderer/features/whiteboard/hooks/useWhiteboardAlignment'
import { useWhiteboardClipboard } from '@renderer/features/whiteboard/hooks/useWhiteboardClipboard'
import { useWhiteboardResize } from '@renderer/features/whiteboard/hooks/useWhiteboardResize'
import { getHorizontalCardAlignmentSelection, withCardAlignment } from '@renderer/features/whiteboard/lib/alignment'
import { positionClipboardSnapshot } from '@renderer/features/whiteboard/lib/clipboard'
import { DEFAULT_EDGE_OPTIONS, DEFAULT_GROUP_SIZE, DEFAULT_TEXT_SIZE, defaultBorderStyle, FLOW_PRO_OPTIONS, GRID_DOT_SIZE, GRID_GAP, GROUP_HORIZONTAL_INSET, MAX_ZOOM, MIN_ZOOM, SNAP_GRID, WHITEBOARD_COLOR_CLASS, WHITEBOARD_COLOR_CLEAR_CLASS, WHITEBOARD_COLORS, WHITEBOARD_MENU_ITEM_CLASS, WHITEBOARD_TOOL_CLASS } from '@renderer/features/whiteboard/lib/constants'
import { getAbsolutePosition, getNodeSize } from '@renderer/features/whiteboard/lib/geometry'
import { isBorderStyle, isCanvasBackgroundStyle, isCanvasLineType, isCanvasSide } from '@renderer/features/whiteboard/lib/guards'
import { readBooleanPreference, readEnumPreference, writeBooleanPreference, writeEnumPreference } from '@renderer/features/whiteboard/lib/preferences'
import { type CanvasSnapshot, type ContextMenuState, type WhiteboardActions, type WhiteboardCanvasProps, type WhiteboardEdge, type WhiteboardNode } from '@renderer/features/whiteboard/types'
import { cn } from '@renderer/lib/cn'
import { WhiteboardCanvas as skin } from '@renderer/themes/parts/whiteboard'
import Surface from '@renderer/themes/Surface'
import { Background, BackgroundVariant, type Connection, ConnectionLineType, ConnectionMode, type FinalConnectionState, MarkerType, type OnConnectStartParams, ReactFlow, reconnectEdge, SelectionMode, useReactFlow, useReactFlowStoreApi, type XYPosition } from '@xyflow/react'
import { AlignHorizontalJustifyCenter, BoxSelect, FilePlus2, FolderPlus, Grid3X3, Magnet, Maximize2, Palette, Redo2, Search, Square, SquareDashed, SquareSlash, Trash2, Undo2 } from 'lucide-react'
import { type KeyboardEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { FloatingSelectionToolbar } from './FloatingSelectionToolbar'
import { BORDER_STYLE_OPTIONS, CANVAS_BACKGROUND_OPTIONS, CANVAS_LINE_OPTIONS, CARD_ALIGNMENT_OPTIONS, EDGE_ARROW_OPTIONS } from './toolbarOptions'
import { WhiteboardCard, WhiteboardImage } from './WhiteboardCard'
import { WhiteboardEdgeLabelInput, WhiteboardEdgeView } from './WhiteboardEdge'
import { WhiteboardGroup } from './WhiteboardGroup'
import { WhiteboardAlignmentGuides, WhiteboardResizeGuides } from './WhiteboardGuides'
import { WhiteboardSearch } from './WhiteboardSearch'
import { WhiteboardZoomControls } from './WhiteboardZoomControls'

const nodeTypes = { text: WhiteboardCard, file: WhiteboardImage, group: WhiteboardGroup }
const edgeTypes = { default: WhiteboardEdgeView }

export function WhiteboardCanvas({ paperId, fileName, nodes, edges, viewport, viewportKey, setNodes, setEdges, onNodesChange, onEdgesChange, onViewportChange, changeText, commitTextDraft, getTextDraft, recordHistory, undo, redo, canUndo, canRedo }: WhiteboardCanvasProps) {
  const hostRef = useRef<HTMLDivElement>(null)
  const lastPointerPositionRef = useRef<XYPosition | null>(null)
  const { screenToFlowPosition, fitView, getNodes } = useReactFlow<WhiteboardNode, WhiteboardEdge>()
  const { edgesStore } = useReactFlowStoreApi<WhiteboardNode, WhiteboardEdge>()
  const [activeCardId, setActiveCardId] = useState<string | null>(null)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [retainCardEditors, setRetainCardEditors] = useState(false)
  const [expandedCardId, setExpandedCardId] = useState<string | null>(null)
  const [editingEdgeId, setEditingEdgeId] = useState<string | null>(null)
  const [searchOpen, setSearchOpen] = useState(false)
  const searchInputRef = useRef<HTMLInputElement>(null)
  const [snapToGrid, setSnapToGrid] = useState(() => readBooleanPreference(`${viewportKey}:grid`, true))
  const [snapToObjects, setSnapToObjects] = useState(() => readBooleanPreference(`${viewportKey}:objects`, true))
  const [canvasBackground, setCanvasBackground] = useState(() => readEnumPreference(`${viewportKey}:background`, CANVAS_BACKGROUND_OPTIONS.map(option => option.value), 'dots'))
  const [canvasLineType, setCanvasLineType] = useState(() => readEnumPreference(`${viewportKey}:line-type`, CANVAS_LINE_OPTIONS.map(option => option.value), 'curve'))
  const canvasBackgroundOption = CANVAS_BACKGROUND_OPTIONS.find(option => option.value === canvasBackground) ?? CANVAS_BACKGROUND_OPTIONS[0]
  const canvasLineOption = CANVAS_LINE_OPTIONS.find(option => option.value === canvasLineType) ?? CANVAS_LINE_OPTIONS[0]
  const {
    alignmentPreview,
    dragHistoryRef,
    startNodeDrag,
    reparentAfterDrag,
    clearAlignmentDrag,
    scheduleAlignmentPreview,
  } = useWhiteboardAlignment(setNodes, recordHistory, snapToObjects, setSearchOpen)
  const { resizeAlignmentPreview, handleNodesChange, beginResize, resizeNode, finishResize } = useWhiteboardResize(setNodes, onNodesChange, recordHistory, snapToObjects)
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null)

  const connectStartRef = useRef<{ nodeId: string, side: string | null } | null>(null)

  const selectedNodes = nodes.filter(node => node.selected)
  const selectedEdges = edges.filter(edge => edge.selected)
  const expandableCardId = selectedNodes.length === 1 && selectedNodes[0].type === 'text' && !selectedEdges.length
    ? selectedNodes[0].id
    : null
  const hasSelectedCard = selectedNodes.some(node => node.type !== 'group')
  const alignmentSelection = getHorizontalCardAlignmentSelection(nodes, selectedNodes)
  const selectedBorderStyles = selectedNodes.map(defaultBorderStyle)
  const selectedBorderStyle = selectedBorderStyles.length && selectedBorderStyles.every(style => style === selectedBorderStyles[0])
    ? selectedBorderStyles[0]
    : ''
  const selectedEdge = selectedEdges.length === 1
    ? selectedEdges[0]
    : undefined
  const preserveEditingCard = retainCardEditors || (editingId !== null && nodes.some(node => node.id === editingId && node.type === 'text'))
  const scrollingCardId = selectedNodes.length === 1 && selectedNodes[0].type === 'text' && selectedNodes[0].id === activeCardId && !selectedEdges.length
    ? activeCardId
    : null
  // 吸附预览独立于 React Flow 的拖动坐标，避免网格更新覆盖吸附位置。
  const visibleNodes = useMemo(() => {
    if (!alignmentPreview)
      return nodes
    return nodes.map((node) => {
      if (node.id !== alignmentPreview.nodeId)
        return node
      const { x, y, parentOrigin, position: snapped } = alignmentPreview
      const position = withCardAlignment(node.position, {
        x,
        y,
        position: { x: snapped.x - parentOrigin.x, y: snapped.y - parentOrigin.y },
      })
      if (position.x === node.position.x && position.y === node.position.y)
        return node
      return { ...node, position }
    })
  }, [alignmentPreview, nodes])

  const endEdgeLabelEdit = useCallback((edgeId: string) => {
    setEditingEdgeId(current => current === edgeId
      ? null
      : current)
  }, [])

  const commitEdgeLabel = useCallback((edgeId: string, label: string) => {
    endEdgeLabelEdit(edgeId)
    const edge = edgesStore.getState().edgeLookup.get(edgeId)
    const currentLabel = typeof edge?.label === 'string'
      ? edge.label
      : ''
    if (!edge || currentLabel === label)
      return
    recordHistory()
    setEdges(current => current.map(item => item.id === edgeId
      ? { ...item, label }
      : item))
  }, [
    edgesStore,
    endEdgeLabelEdit,
    recordHistory,
    setEdges,
  ])

  const visibleEdges = useMemo(() => {
    if (!editingEdgeId)
      return edges
    return edges.map(edge => edge.id === editingEdgeId
      ? {
          ...edge,
          data: {
            ...edge.data,
            labelEditor: (
              <WhiteboardEdgeLabelInput
                id={edge.id}
                label={typeof edge.label === 'string'
                  ? edge.label
                  : ''}
                onCommit={commitEdgeLabel}
                onCancel={endEdgeLabelEdit}
              />
            ),
          },
        }
      : edge)
  }, [
    commitEdgeLabel,
    edges,
    editingEdgeId,
    endEdgeLabelEdit,
  ])

  const reconnect = useCallback((id: string, connection: Connection) => {
    if (!connection.source || !connection.target || connection.source === connection.target)
      return
    recordHistory()
    setEdges((current) => {
      const edge = current.find(item => item.id === id)
      return edge
        ? reconnectEdge(edge, connection, current, { shouldReplaceId: false })
        : current
    })
  }, [recordHistory, setEdges])

  const deleteGroup = useCallback((id: string) => {
    const currentNodes = getNodes()
    const group = currentNodes.find(node => node.id === id && node.type === 'group')
    if (!group)
      return
    const byId = new Map(currentNodes.map(node => [node.id, node]))
    recordHistory()
    setEditingId((editingId) => {
      if (editingId === id)
        return null
      return editingId
    })
    setNodes(current => current.flatMap((node) => {
      if (node.id === id)
        return []
      if (node.parentId === id) {
        return [
          {
            ...node,
            parentId: undefined,
            position: getAbsolutePosition(node, byId),
            selected: false,
          },
        ]
      }
      return [node]
    }))
    setEdges(current => current.filter(edge => edge.source !== id && edge.target !== id))
  }, [
    getNodes,
    recordHistory,
    setEdges,
    setNodes,
  ])
  const expandCard = useCallback((id: string) => {
    if (editingId !== id) {
      if (editingId)
        commitTextDraft(editingId)
      recordHistory()
    }
    setActiveCardId(id)
    setEditingId(id)
    setExpandedCardId(id)
  }, [commitTextDraft, editingId, recordHistory])
  const collapseCard = useCallback((id: string) => {
    setExpandedCardId(current => current === id
      ? null
      : current)
  }, [])
  const actions = useMemo<WhiteboardActions>(() => ({
    paperId,
    fileName,
    activeCardId: scrollingCardId,
    editingId,
    expandedCardId,
    editorOverlayHost: hostRef,
    getText: getTextDraft,
    retainCardEditors: () => setRetainCardEditors(true),
    beginEdit: (id: string) => {
      if (editingId === id)
        return
      if (editingId && editingId !== id)
        commitTextDraft(editingId)
      recordHistory()
      setActiveCardId(id)
      setEditingId(id)
    },
    collapseCard,
    deleteGroup,
    changeText,
    changeLabel: (id: string, label: string) => {
      setNodes(current => current.map(item => item.id === id
        ? {
            ...item,
            data: { ...item.data, label },
          }
        : item))
    },
    endEdit: (id?: string) => {
      const targetId = id ?? editingId
      if (targetId)
        commitTextDraft(targetId)
      setEditingId(current => id && current !== id
        ? current
        : null)
    },
    resizeStart: beginResize,
    resize: resizeNode,
    resizeEnd: finishResize,
    reconnect,
  }), [
    changeText,
    commitTextDraft,
    collapseCard,
    beginResize,
    deleteGroup,
    finishResize,
    getTextDraft,
    editingId,
    expandedCardId,
    fileName,
    paperId,
    reconnect,
    recordHistory,
    scrollingCardId,
    setNodes,
    resizeNode,
  ])

  const addCardAt = useCallback((x: number, y: number, text: string, image?: { file: string, width: number, height: number }) => {
    const { width, height } = image ?? DEFAULT_TEXT_SIZE
    recordHistory()
    const position = { x: x - width / 2, y: y - height / 2 }
    const group = getNodes()
      .filter(node => node.type === 'group')
      .filter((node) => {
        const size = getNodeSize(node)
        return x >= node.position.x && x <= node.position.x + size.width && y >= node.position.y && y <= node.position.y + size.height
      })
      .sort((left, right) => getNodeSize(left).width * getNodeSize(left).height - getNodeSize(right).width * getNodeSize(right).height)[0]
    const id = crypto.randomUUID()
    const node: WhiteboardNode = {
      id,
      type: image ? 'file' : 'text',
      position: group
        ? { x: position.x - group.position.x, y: position.y - group.position.y }
        : position,
      ...(group
        ? { parentId: group.id }
        : {}),
      width,
      height,
      style: { width, height },
      selected: true,
      data: { text, label: '', file: image?.file },
    }
    setNodes(current => [
      ...current.map(item => ({ ...item, selected: false })),
      node,
    ])
    if (image) {
      setEdges(current => current.map(edge => edge.selected
        ? { ...edge, selected: false }
        : edge))
      setActiveCardId(null)
      setEditingEdgeId(null)
      setSearchOpen(false)
    }
    setEditingId(image ? null : id)
    setContextMenu(null)
  }, [
    getNodes,
    recordHistory,
    setEdges,
    setNodes,
  ])

  const addTextAt = (x: number, y: number, text = '') => addCardAt(x, y, text)

  const addGroupAt = useCallback((x: number, y: number) => {
    recordHistory()
    const selectedCards = nodes.filter(node => node.type !== 'group' && node.selected)
    const byId = new Map(nodes.map(node => [node.id, node]))
    let x0 = x - DEFAULT_GROUP_SIZE.width / 2
    let y0 = y - DEFAULT_GROUP_SIZE.height / 2
    let width = DEFAULT_GROUP_SIZE.width
    let height = DEFAULT_GROUP_SIZE.height
    if (selectedCards.length) {
      const bounds = selectedCards.map((node) => {
        const position = getAbsolutePosition(node, byId)
        const size = getNodeSize(node)
        return {
          x: position.x,
          y: position.y,
          right: position.x + size.width,
          bottom: position.y + size.height,
        }
      })
      x0 = Math.min(...bounds.map(box => box.x)) - GROUP_HORIZONTAL_INSET
      y0 = Math.min(...bounds.map(box => box.y)) - 54
      width = Math.max(...bounds.map(box => box.right)) - x0 + GROUP_HORIZONTAL_INSET
      height = Math.max(...bounds.map(box => box.bottom)) - y0 + 32
    }
    const groupId = crypto.randomUUID()
    const group: WhiteboardNode = {
      id: groupId,
      type: 'group',
      position: { x: x0, y: y0 },
      width,
      height,
      style: { width, height },
      zIndex: -1,
      selected: selectedCards.length === 0,
      data: { text: '', label: '新分组' },
    }
    const selectedIds = new Set(selectedCards.map(node => node.id))
    const next = nodes.map((node) => {
      if (!selectedIds.has(node.id))
        return { ...node, selected: false }
      const position = getAbsolutePosition(node, byId)
      return {
        ...node,
        parentId: groupId,
        position: { x: position.x - x0, y: position.y - y0 },
        selected: false,
      }
    })
    setNodes([group, ...next])
    setEditingId(groupId)
    setContextMenu(null)
  }, [nodes, recordHistory, setNodes])

  const createEdge = useCallback((connection: Connection, history = true) => {
    if (!connection.source || !connection.target || connection.source === connection.target)
      return
    if (history)
      recordHistory()
    const edge: WhiteboardEdge = {
      id: crypto.randomUUID(),
      source: connection.source,
      target: connection.target,
      ...(connection.sourceHandle
        ? { sourceHandle: connection.sourceHandle }
        : {}),
      ...(connection.targetHandle
        ? { targetHandle: connection.targetHandle }
        : {}),
      markerEnd: { type: MarkerType.ArrowClosed },
      data: { lineType: canvasLineType },
      type: 'default',
    }
    setEdges(current => [...current, edge])
  }, [canvasLineType, recordHistory, setEdges])

  const handleConnectEnd = useCallback((event: MouseEvent | TouchEvent, state: FinalConnectionState) => {
    const start = connectStartRef.current
    connectStartRef.current = null
    const point = 'changedTouches' in event
      ? event.changedTouches[0] ?? event.touches[0]
      : event
    if (!start || !point || !state.to || state.toNode)
      return
    const position = screenToFlowPosition({ x: point.clientX, y: point.clientY })
    const textPosition = { x: position.x - DEFAULT_TEXT_SIZE.width / 2, y: position.y - DEFAULT_TEXT_SIZE.height / 2 }
    const newId = crypto.randomUUID()
    const node: WhiteboardNode = {
      id: newId,
      type: 'text',
      position: textPosition,
      width: DEFAULT_TEXT_SIZE.width,
      height: DEFAULT_TEXT_SIZE.height,
      style: DEFAULT_TEXT_SIZE,
      selected: true,
      data: { text: '', label: '' },
    }
    recordHistory()
    setNodes(current => [
      ...current.map(item => ({ ...item, selected: false })),
      node,
    ])
    setEdges(current => [
      ...current,
      {
        id: crypto.randomUUID(),
        source: start.nodeId,
        target: newId,
        ...(isCanvasSide(start.side)
          ? { sourceHandle: start.side }
          : {}),
        markerEnd: { type: MarkerType.ArrowClosed },
        data: { lineType: canvasLineType },
        type: 'default',
      },
    ])
    setEditingId(newId)
  }, [
    recordHistory,
    screenToFlowPosition,
    canvasLineType,
    setEdges,
    setNodes,
  ])

  const handleDeleteSelection = useCallback(() => {
    const removedIds = new Set(nodes.filter(node => node.selected).map(node => node.id))
    const removedEdgeIds = new Set(edges.filter(edge => edge.selected).map(edge => edge.id))
    if (!removedIds.size && !removedEdgeIds.size)
      return
    setActiveCardId(null)
    recordHistory()
    const byId = new Map(nodes.map(node => [node.id, node]))
    setNodes(nodes.flatMap((node) => {
      if (removedIds.has(node.id))
        return []
      if (node.parentId && removedIds.has(node.parentId)) {
        const position = getAbsolutePosition(node, byId)
        return [
          {
            ...node,
            parentId: undefined,
            position,
            selected: false,
          },
        ]
      }
      return [
        { ...node, selected: false },
      ]
    }))
    setEdges(edges.filter(edge => !removedEdgeIds.has(edge.id) && !removedIds.has(edge.source) && !removedIds.has(edge.target)))
  }, [
    edges,
    nodes,
    recordHistory,
    setEdges,
    setNodes,
  ])

  const handleKeyDown = useCallback((event: KeyboardEvent<HTMLDivElement>) => {
    if (expandedCardId)
      return
    const target = event.target
    if (target instanceof Element && target.closest('input, textarea, [contenteditable="true"]'))
      return
    const modifier = event.ctrlKey
    if (modifier && event.key.toLowerCase() === 'z') {
      event.preventDefault()
      if (event.shiftKey)
        redo()
      else
        undo()
    }
    else if (modifier && event.key.toLowerCase() === 'y') {
      event.preventDefault()
      redo()
    }
    else if (modifier && event.key.toLowerCase() === 'a') {
      event.preventDefault()
      setNodes(current => current.map(node => ({ ...node, selected: true })))
    }
    else if (event.key === 'Delete' || event.key === 'Backspace') {
      event.preventDefault()
      handleDeleteSelection()
    }
    else if (event.key === 'Escape') {
      setContextMenu(null)
      setEditingId(null)
      setNodes(current => current.map(node => ({ ...node, selected: false })))
      setEdges(current => current.map(edge => ({ ...edge, selected: false })))
    }
  }, [
    expandedCardId,
    handleDeleteSelection,
    redo,
    setEdges,
    setNodes,
    undo,
  ])

  const pasteClipboardSnapshot = useCallback((snapshot: CanvasSnapshot, center: XYPosition) => {
    if (!snapshot.nodes.length)
      return
    const pasted = positionClipboardSnapshot(snapshot, center)
    recordHistory()
    setNodes(current => [
      ...current.map(node => node.selected
        ? { ...node, selected: false }
        : node),
      ...pasted.nodes,
    ])
    setEdges(current => [
      ...current.map(edge => edge.selected
        ? { ...edge, selected: false }
        : edge),
      ...pasted.edges,
    ])
    setActiveCardId(null)
    setEditingId(null)
    setEditingEdgeId(null)
    setContextMenu(null)
    setSearchOpen(false)
  }, [recordHistory, setEdges, setNodes])
  const { onCopy, onPaste } = useWhiteboardClipboard({
    nodes,
    edges,
    paperId,
    expandedCardId,
    hostRef,
    lastPointerPositionRef,
    addCardAt,
    pasteClipboardSnapshot,
  })
  const updateSelectedColor = useCallback((color: string | undefined) => {
    if (!selectedNodes.length && !selectedEdges.length)
      return
    recordHistory()
    if (selectedNodes.length) {
      setNodes(current => current.map(node => node.selected
        ? {
            ...node,
            data: { ...node.data, color },
          }
        : node))
    }
    if (selectedEdges.length) {
      setEdges(current => current.map(edge => edge.selected
        ? {
            ...edge,
            data: { ...edge.data, color },
          }
        : edge))
    }
  }, [
    recordHistory,
    selectedEdges.length,
    selectedNodes.length,
    setEdges,
    setNodes,
  ])

  const groupSelection = useCallback(() => {
    const rect = hostRef.current?.getBoundingClientRect()
    if (rect) {
      const point = screenToFlowPosition({ x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 })
      addGroupAt(point.x, point.y)
    }
  }, [addGroupAt, screenToFlowPosition])

  const updateSelectedBorderStyle = useCallback((value: string) => {
    if (!isBorderStyle(value) || !selectedNodes.length)
      return
    if (!selectedNodes.some(node => defaultBorderStyle(node) !== value)) {
      return
    }
    recordHistory()
    setNodes(current => current.map((node) => {
      if (!node.selected)
        return node
      return {
        ...node,
        data: { ...node.data, borderStyle: value },
      }
    }))
  }, [recordHistory, selectedNodes, setNodes])

  const updateCanvasBackground = useCallback((value: string) => {
    if (!isCanvasBackgroundStyle(value))
      return
    setCanvasBackground(value)
    writeEnumPreference(`${viewportKey}:background`, value)
  }, [viewportKey])

  const updateCanvasLineType = useCallback((value: string) => {
    if (!isCanvasLineType(value))
      return
    if (edges.some(edge => (edge.data?.lineType ?? 'curve') !== value)) {
      recordHistory()
      setEdges(current => current.map(edge => ({
        ...edge,
        data: { ...edge.data, lineType: value },
      })))
    }
    setCanvasLineType(value)
    writeEnumPreference(`${viewportKey}:line-type`, value)
  }, [
    edges,
    recordHistory,
    setEdges,
    viewportKey,
  ])

  const alignSelectedCards = useCallback((value: string) => {
    if (!alignmentSelection || !CARD_ALIGNMENT_OPTIONS.some(option => option.value === value))
      return
    const byId = new Map(nodes.map(node => [node.id, node]))
    const center = (alignmentSelection.left + alignmentSelection.right) / 2
    const nextPositions = new Map<string, number>()
    for (const card of alignmentSelection.cards) {
      const width = getNodeSize(card).width
      const desiredAbsoluteX = value === 'left'
        ? alignmentSelection.left
        : value === 'center'
          ? center - width / 2
          : alignmentSelection.right - width
      const parent = card.parentId
        ? byId.get(card.parentId)
        : undefined
      const parentX = parent
        ? getAbsolutePosition(parent, byId).x
        : 0
      const nextX = desiredAbsoluteX - parentX
      if (Math.abs(card.position.x - nextX) > 0.01)
        nextPositions.set(card.id, nextX)
    }
    if (!nextPositions.size)
      return
    recordHistory()
    setNodes(current => current.map((node) => {
      const x = nextPositions.get(node.id)
      if (x === undefined)
        return node
      return {
        ...node,
        position: { ...node.position, x },
      }
    }))
  }, [
    alignmentSelection,
    nodes,
    recordHistory,
    setNodes,
  ])

  useEffect(() => {
    if (expandedCardId)
      return
    const openSearch = (event: globalThis.KeyboardEvent) => {
      if (event.isComposing || !event.ctrlKey || event.altKey || event.shiftKey || event.key.toLowerCase() !== 'f')
        return
      event.preventDefault()
      if (searchInputRef.current)
        searchInputRef.current.focus()
      else
        setSearchOpen(true)
    }
    window.addEventListener('keydown', openSearch)
    return () => window.removeEventListener('keydown', openSearch)
  }, [expandedCardId])

  const closeSearch = () => {
    setSearchOpen(false)
    hostRef.current?.focus({ preventScroll: true })
  }

  const jumpToSearchResult = (id: string) => {
    closeSearch()
    setActiveCardId(null)
    setNodes(current => current.map((node) => {
      const selected = node.id === id
      return !!node.selected === selected
        ? node
        : { ...node, selected }
    }))
    setEdges(current => current.map(edge => edge.selected
      ? { ...edge, selected: false }
      : edge))
    void fitView({
      nodes: [
        { id },
      ],
      includeHiddenNodes: true,
      maxZoom: 1,
      padding: 0.28,
    })
  }

  const fitSelection = () => {
    const ids = new Set(selectedNodes.map(node => node.id))
    for (const edge of selectedEdges) {
      ids.add(edge.source)
      ids.add(edge.target)
    }
    if (ids.size) {
      void fitView({
        nodes: Array.from(ids, id => ({ id })),
        includeHiddenNodes: true,
        maxZoom: 1,
        padding: 0.22,
      })
    }
  }

  const selectedEdgeArrowMode = selectedEdge
    ? selectedEdge.markerStart && selectedEdge.markerEnd
      ? 'both'
      : selectedEdge.markerStart
        ? 'from'
        : selectedEdge.markerEnd
          ? 'to'
          : 'none'
    : null
  const selectedBorderValue = selectedBorderStyle || ''
  const updateSelectedEdgeArrowMode = useCallback((value: string) => {
    if (!selectedEdge)
      return
    const mode = EDGE_ARROW_OPTIONS.find(option => option.value === value)?.value
    if (!mode)
      return

    const hasSourceArrow = mode === 'from' || mode === 'both'
    const hasTargetArrow = mode === 'to' || mode === 'both'
    if (Boolean(selectedEdge.markerStart) === hasSourceArrow && Boolean(selectedEdge.markerEnd) === hasTargetArrow)
      return

    const markerStart = hasSourceArrow
      ? { type: MarkerType.ArrowClosed }
      : undefined
    const markerEnd = hasTargetArrow
      ? { type: MarkerType.ArrowClosed }
      : undefined
    recordHistory()
    setEdges(current => current.map(edge => edge.id === selectedEdge.id
      ? {
          ...edge,
          markerStart,
          markerEnd,
        }
      : edge))
  }, [recordHistory, selectedEdge, setEdges])

  const selectionToolbar = useMemo(() => {
    if (!selectedNodes.length && !selectedEdges.length)
      return null
    const arrowOption = EDGE_ARROW_OPTIONS.find(option => option.value === (selectedEdgeArrowMode ?? 'none')) ?? EDGE_ARROW_OPTIONS[0]
    return (
      <>
        {hasSelectedCard && <button type="button" className={WHITEBOARD_TOOL_CLASS} title="将选中卡片分组" aria-label="将选中卡片分组" onClick={groupSelection}><BoxSelect size={16} /></button>}
        {expandableCardId && (
          <button
            type="button"
            className={WHITEBOARD_TOOL_CLASS}
            title="放大卡片编辑区"
            aria-label="放大卡片编辑区"
            data-whiteboard-expand-card={expandableCardId}
            onMouseDown={event => event.preventDefault()}
            onClick={() => expandCard(expandableCardId)}
          >
            <Maximize2 size={16} />
          </button>
        )}
        <DropdownMenu.Root>
          <DropdownMenu.Trigger asChild>
            <button type="button" className={WHITEBOARD_TOOL_CLASS} title="颜色" aria-label="选择颜色">
              <Palette size={16} />
            </button>
          </DropdownMenu.Trigger>
          <DropdownMenu.Portal>
            <DropdownMenu.Content align="start" sideOffset={4} className={cn('z-50', skin.DropdownMenuContent)}>
              <Surface variant="menu" />
              <div className={cn('grid grid-cols-3', skin.container)}>
                {WHITEBOARD_COLORS.map(color => (
                  <DropdownMenu.Item
                    key={color.id}
                    className={cn('grid cursor-pointer place-items-center', skin.DropdownMenuItem)}
                    title={color.name}
                    aria-label={color.name}
                    onSelect={() => updateSelectedColor(color.id)}
                  >
                    <span className={WHITEBOARD_COLOR_CLASS} style={{ backgroundColor: color.value }} />
                  </DropdownMenu.Item>
                ))}
                <DropdownMenu.Item
                  className={cn('grid cursor-pointer place-items-center', skin.DropdownMenuItem)}
                  title="清除颜色"
                  aria-label="清除颜色"
                  onSelect={() => updateSelectedColor(undefined)}
                >
                  <span className={WHITEBOARD_COLOR_CLEAR_CLASS} />
                </DropdownMenu.Item>
              </div>
            </DropdownMenu.Content>
          </DropdownMenu.Portal>
        </DropdownMenu.Root>
        {selectedNodes.length > 0 && (
          <Select
            value={selectedBorderValue}
            options={BORDER_STYLE_OPTIONS}
            ariaLabel={`边框样式：${BORDER_STYLE_OPTIONS.find(option => option.value === selectedBorderStyle)?.label ?? '混合边框'}`}
            trigger={(
              <button type="button" className={WHITEBOARD_TOOL_CLASS} title={`边框样式：${BORDER_STYLE_OPTIONS.find(option => option.value === selectedBorderStyle)?.label ?? '混合边框'}`}>
                {selectedBorderStyle === 'none'
                  ? <SquareSlash size={16} />
                  : selectedBorderStyle === 'solid'
                    ? <Square size={16} />
                    : <SquareDashed size={16} />}
              </button>
            )}
            contentClassName="min-w-36"
            onChange={updateSelectedBorderStyle}
          />
        )}
        {alignmentSelection && (
          <Select
            value=""
            options={CARD_ALIGNMENT_OPTIONS}
            ariaLabel="卡片对齐"
            trigger={(
              <button type="button" className={WHITEBOARD_TOOL_CLASS} title="卡片对齐">
                <AlignHorizontalJustifyCenter size={16} />
              </button>
            )}
            contentClassName="min-w-36"
            onChange={alignSelectedCards}
          />
        )}
        {selectedEdge && (
          <>
            <span className={cn('h-5 w-px', skin.spanBgHairline)} />
            {editingEdgeId !== selectedEdge.id && (
              <input
                className={cn('h-7 w-32', skin.input)}
                aria-label="连线标签"
                placeholder="连线标签"
                value={typeof selectedEdge.label === 'string'
                  ? selectedEdge.label
                  : ''}
                onFocus={recordHistory}
                onChange={(event) => {
                  const label = event.currentTarget.value
                  setEdges(current => current.map(edge => edge.id === selectedEdge.id
                    ? { ...edge, label }
                    : edge))
                }}
              />
            )}
            <Select
              value={selectedEdgeArrowMode ?? 'none'}
              options={EDGE_ARROW_OPTIONS}
              ariaLabel={`箭头方向：${arrowOption.label}`}
              contentClassName="min-w-36"
              trigger={(
                <button type="button" className={WHITEBOARD_TOOL_CLASS} title={`箭头方向：${arrowOption.label}`}>
                  {arrowOption.mark}
                </button>
              )}
              onChange={updateSelectedEdgeArrowMode}
            />
          </>
        )}
        <button type="button" className={cn(WHITEBOARD_TOOL_CLASS, skin.buttonTextDangerText)} title="删除选中内容" aria-label="删除选中内容" onClick={handleDeleteSelection}><Trash2 size={16} /></button>
      </>
    )
  }, [
    editingEdgeId,
    expandableCardId,
    expandCard,
    alignmentSelection,
    alignSelectedCards,
    groupSelection,
    hasSelectedCard,
    handleDeleteSelection,
    recordHistory,
    selectedEdge,
    selectedEdgeArrowMode,
    selectedEdges.length,
    selectedBorderValue,
    selectedBorderStyle,
    selectedNodes.length,
    setEdges,
    updateSelectedEdgeArrowMode,
    updateSelectedBorderStyle,
    updateSelectedColor,
  ])
  const selectionToolbarEdgeId = selectedNodes.length
    ? null
    : selectedEdges[0]?.id ?? null
  const selectionToolbarContext = useMemo<WhiteboardSelectionToolbarContextValue>(() => ({
    edgeId: selectionToolbarEdgeId,
    content: selectionToolbar,
    hostRef,
  }), [selectionToolbar, selectionToolbarEdgeId])

  return (
    <div
      ref={hostRef}
      tabIndex={0}
      className={cn('pb-whiteboard relative isolate h-full min-h-0 min-w-0 overflow-hidden', skin.pbWhiteboard)}
      onKeyDownCapture={(event) => {
        if (expandedCardId)
          return
        if (event.key === 'Escape' && !event.nativeEvent.isComposing && !searchOpen)
          setActiveCardId(null)
      }}
      onKeyDown={handleKeyDown}
      onPointerMove={(event) => {
        const target = event.target
        lastPointerPositionRef.current = target instanceof Element && target.closest('.react-flow')
          ? { x: event.clientX, y: event.clientY }
          : null
      }}
      onPointerLeave={() => {
        lastPointerPositionRef.current = null
      }}
      onCopy={onCopy}
      onPaste={onPaste}
      onClick={() => contextMenu && setContextMenu(null)}
      onDoubleClick={(event) => {
        const target = event.target
        if (!(target instanceof Element && target.matches('.react-flow__pane')))
          return
        const point = screenToFlowPosition({ x: event.clientX, y: event.clientY })
        addTextAt(point.x, point.y)
      }}
    >
      <WhiteboardSelectionToolbarContext value={selectionToolbarContext}>
        <WhiteboardActionsContext value={actions}>
          <ReactFlow<WhiteboardNode, WhiteboardEdge>
            nodes={visibleNodes}
            edges={visibleEdges}
            onlyRenderVisibleElements={!preserveEditingCard}
            nodeTypes={nodeTypes}
            edgeTypes={edgeTypes}
            onNodesChange={handleNodesChange}
            onEdgesChange={onEdgesChange}
            onConnect={connection => createEdge(connection)}
            onNodeClick={(event, node) => {
              setActiveCardId(node.type === 'text' && !event.ctrlKey && !event.shiftKey
                ? node.id
                : null)
            }}
            onEdgeClick={() => setActiveCardId(null)}
            onEdgeDoubleClick={(event, edge) => {
              event.stopPropagation()
              setActiveCardId(null)
              setEditingEdgeId(edge.id)
            }}
            edgesReconnectable={false}
            connectionRadius={20 / viewport.zoom}
            onConnectStart={(_, params: OnConnectStartParams) => {
              connectStartRef.current = params.nodeId
                ? { nodeId: params.nodeId, side: params.handleId }
                : null
            }}
            onConnectEnd={handleConnectEnd}
            connectionMode={ConnectionMode.Loose}
            connectionLineType={canvasLineType === 'straight'
              ? ConnectionLineType.Straight
              : canvasLineType === 'orthogonal'
                ? ConnectionLineType.Step
                : ConnectionLineType.Bezier}
            snapToGrid={snapToGrid}
            snapGrid={SNAP_GRID}
            isValidConnection={connection => connection.source !== connection.target}
            onNodeDragStart={startNodeDrag}
            onSelectionStart={() => setActiveCardId(null)}
            onSelectionDragStart={() => {
              setSearchOpen(false)
              if (!dragHistoryRef.current) {
                recordHistory()
                dragHistoryRef.current = true
              }
            }}
            onSelectionDragStop={() => {
              dragHistoryRef.current = false
            }}
            onNodeDragStop={reparentAfterDrag}
            onMoveStart={() => {
              const focused = document.activeElement
              if (focused instanceof HTMLElement && focused.matches('.react-flow input, .react-flow [contenteditable="true"]'))
                focused.blur()
            }}
            onMove={scheduleAlignmentPreview}
            onMoveEnd={(_, nextViewport) => onViewportChange(nextViewport)}
            onPaneContextMenu={(event) => {
              event.preventDefault()
              const point = screenToFlowPosition({ x: event.clientX, y: event.clientY })
              const rect = hostRef.current?.getBoundingClientRect()
              setContextMenu({
                x: event.clientX - (rect?.left ?? 0),
                y: event.clientY - (rect?.top ?? 0),
                canvasX: point.x,
                canvasY: point.y,
              })
            }}
            onPaneClick={() => {
              hostRef.current?.focus({ preventScroll: true })
              setActiveCardId(null)
              setContextMenu(null)
              setSearchOpen(false)
            }}
            defaultViewport={viewport}
            minZoom={MIN_ZOOM}
            maxZoom={MAX_ZOOM}
            panOnDrag={[2]}
            panActivationKeyCode="Space"
            selectionOnDrag
            selectionMode={SelectionMode.Partial}
            selectionKeyCode="Shift"
            multiSelectionKeyCode={['Control', 'Meta']}
            zoomOnScroll
            zoomOnPinch
            zoomOnDoubleClick={false}
            deleteKeyCode={null}
            connectOnClick={false}
            defaultEdgeOptions={DEFAULT_EDGE_OPTIONS}
            proOptions={FLOW_PRO_OPTIONS}
            className={skin.ReactFlow}
          >
            {canvasBackground !== 'none' && (
              <Background
                variant={canvasBackground === 'dots'
                  ? BackgroundVariant.Dots
                  : BackgroundVariant.Lines}
                gap={GRID_GAP}
                size={canvasBackground === 'dots'
                  ? GRID_DOT_SIZE
                  : 1}
                offset={canvasBackground === 'dots'
                  ? (GRID_DOT_SIZE - GRID_GAP) / 2
                  : 0}
                color={snapToGrid
                  ? 'color-mix(in srgb, var(--color-accent) 35%, var(--color-graph-edge-hi))'
                  : 'var(--color-graph-edge-hi)'}
                style={canvasBackground === 'grid'
                  ? { opacity: 0.35 }
                  : undefined}
              />
            )}
            {alignmentPreview && <WhiteboardAlignmentGuides alignment={alignmentPreview} />}
            {resizeAlignmentPreview && (resizeAlignmentPreview.alignment.x || resizeAlignmentPreview.alignment.y) && (
              <WhiteboardAlignmentGuides alignment={resizeAlignmentPreview.alignment} />
            )}
            {resizeAlignmentPreview && resizeAlignmentPreview.dimensions.length > 0 && (
              <WhiteboardResizeGuides guides={resizeAlignmentPreview.dimensions} />
            )}
          </ReactFlow>
        </WhiteboardActionsContext>
      </WhiteboardSelectionToolbarContext>
      {selectedNodes.length > 0 && selectionToolbar && (
        <FloatingSelectionToolbar hostRef={hostRef} nodeIds={selectedNodes.map(node => node.id)}>
          {selectionToolbar}
        </FloatingSelectionToolbar>
      )}

      <div className={cn('canvas-tools absolute top-3 left-3 z-10 flex items-center', skin.container2)}>
        <Surface variant="toolbar" />
        <button
          type="button"
          className={WHITEBOARD_TOOL_CLASS}
          title="新建文本卡片"
          aria-label="新建文本卡片"
          onClick={() => {
            const rect = hostRef.current?.getBoundingClientRect()
            if (rect) {
              const point = screenToFlowPosition({ x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 })
              addTextAt(point.x, point.y)
            }
          }}
        >
          <FilePlus2 size={16} />
        </button>
        <button type="button" className={WHITEBOARD_TOOL_CLASS} title="新建分组" aria-label="新建分组" onClick={groupSelection}><FolderPlus size={16} /></button>
        <span className={cn('h-5 w-px', skin.spanBgHairline)} />
        <button type="button" className={WHITEBOARD_TOOL_CLASS} title="撤销（Ctrl+Z）" aria-label="撤销" disabled={!canUndo} onClick={undo}><Undo2 size={16} /></button>
        <button type="button" className={WHITEBOARD_TOOL_CLASS} title="重做（Ctrl+Y）" aria-label="重做" disabled={!canRedo} onClick={redo}><Redo2 size={16} /></button>
        <span className={cn('h-5 w-px', skin.spanBgHairline)} />
        <button
          type="button"
          className={WHITEBOARD_TOOL_CLASS}
          title={snapToGrid ? '网格吸附已开启' : '网格吸附已关闭'}
          aria-label="吸附到网格"
          aria-pressed={snapToGrid}
          onClick={() => {
            const next = !snapToGrid
            setSnapToGrid(next)
            writeBooleanPreference(`${viewportKey}:grid`, next)
          }}
        >
          <Grid3X3 size={16} />
        </button>
        <button
          type="button"
          className={WHITEBOARD_TOOL_CLASS}
          title={snapToObjects ? '卡片对齐吸附已开启' : '卡片对齐吸附已关闭'}
          aria-label="卡片对齐吸附"
          aria-pressed={snapToObjects}
          onClick={() => {
            const next = !snapToObjects
            setSnapToObjects(next)
            if (!next)
              clearAlignmentDrag()
            writeBooleanPreference(`${viewportKey}:objects`, next)
          }}
        >
          <Magnet size={16} />
        </button>
        <span className={cn('h-5 w-px', skin.spanBgHairline)} />
        <Select
          value={canvasBackground}
          options={CANVAS_BACKGROUND_OPTIONS}
          ariaLabel={`画布背景：${canvasBackgroundOption.label}`}
          contentClassName="min-w-32"
          trigger={(
            <button type="button" className={WHITEBOARD_TOOL_CLASS} title={`画布背景：${canvasBackgroundOption.label}`}>
              {canvasBackgroundOption.mark}
            </button>
          )}
          onChange={updateCanvasBackground}
        />
        <Select
          value={canvasLineType}
          options={CANVAS_LINE_OPTIONS}
          ariaLabel={`连线样式：${canvasLineOption.label}`}
          contentClassName="min-w-32"
          trigger={(
            <button type="button" className={WHITEBOARD_TOOL_CLASS} title={`连线样式：${canvasLineOption.label}`}>
              {canvasLineOption.mark}
            </button>
          )}
          onChange={updateCanvasLineType}
        />
      </div>

      <div className={cn('canvas-tools absolute top-3 right-3 z-10', skin.container3)}>
        <Surface variant="toolbar" />
        <button
          type="button"
          className={WHITEBOARD_TOOL_CLASS}
          title="搜索卡片和分组（Ctrl+F）"
          aria-label="搜索卡片和分组"
          aria-expanded={searchOpen}
          aria-pressed={searchOpen}
          onClick={() => searchOpen
            ? closeSearch()
            : setSearchOpen(true)}
        >
          <Search size={16} />
        </button>
      </div>
      {searchOpen && <WhiteboardSearch nodes={nodes} inputRef={searchInputRef} onPick={jumpToSearchResult} onClose={closeSearch} />}

      {nodes.length === 0 && (
        <div className={cn('pointer-events-none absolute inset-0 flex items-center justify-center', skin.hint)}>
          双击画布或点击左上角添加文本卡片；拖动卡片边缘可创建连线和新卡片
        </div>
      )}

      {contextMenu && (
        <div className={cn('absolute z-20 min-w-44', skin.container4)} style={{ left: contextMenu.x, top: contextMenu.y }} onClick={event => event.stopPropagation()}>
          <Surface variant="menu" />
          <button type="button" className={WHITEBOARD_MENU_ITEM_CLASS} onClick={() => addTextAt(contextMenu.canvasX, contextMenu.canvasY)}>
            <FilePlus2 size={15} />
            新建文本卡片
          </button>
          <button type="button" className={WHITEBOARD_MENU_ITEM_CLASS} onClick={() => addGroupAt(contextMenu.canvasX, contextMenu.canvasY)}>
            <FolderPlus size={15} />
            新建分组
          </button>
        </div>
      )}

      <WhiteboardZoomControls canFitAll={nodes.length > 0} canFitSelection={selectedNodes.length > 0 || selectedEdges.length > 0} onFitSelection={fitSelection} />
    </div>
  )
}
