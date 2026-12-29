import { useCallback, useEffect, useRef, useState } from 'react'
import { type useLatexLayout } from './useLatexLayout'

/**
 * @description 协调左栏视图、搜索快捷键和同步面板的打开方式。
 */
export function useLatexNavigation(workspaceElementRef: React.RefObject<HTMLDivElement | null>, layout: ReturnType<typeof useLatexLayout>) {
  const { focused, leaveFocus, workspaceGridRef, transitionPanel } = layout
  const [filesCollapsed, setFilesCollapsed] = useState(false)
  // 文件列模式与搜索状态仅在当前会话内保留。
  const [filesPanelMode, setFilesPanelMode] = useState<'files' | 'outline' | 'search' | 'overleaf'>('files')
  const filesPanelModeRef = useRef(filesPanelMode)
  filesPanelModeRef.current = filesPanelMode
  const [searchFocusRequest, setSearchFocusRequest] = useState(0)

  const expandSidebar = useCallback(() => {
    if (focused)
      leaveFocus()
    const track = workspaceGridRef.current?.getTrackById('column', 'files')
    if (track?.isCollapsed()) {
      track.expand()
      setFilesCollapsed(false)
    }
  }, [focused, leaveFocus, workspaceGridRef])

  const openWorkspaceSearch = useCallback(() => {
    expandSidebar()
    setFilesPanelMode('search')
    setSearchFocusRequest(value => value + 1)
  }, [expandSidebar])

  const selectSidebarView = (view: typeof filesPanelMode) => {
    transitionPanel('files', () => {
      if (!filesCollapsed && filesPanelMode === view) {
        const track = workspaceGridRef.current?.getTrackById('column', 'files')
        track?.collapse()
        setFilesCollapsed(track?.isCollapsed() ?? false)
        return
      }
      if (view === 'search') {
        openWorkspaceSearch()
        return
      }
      expandSidebar()
      setFilesPanelMode(view)
    })
  }

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey || !event.shiftKey || event.key.toLowerCase() !== 'f')
        return
      if (!(event.target instanceof Node) || !workspaceElementRef.current?.contains(event.target))
        return
      event.preventDefault()
      openWorkspaceSearch()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [openWorkspaceSearch, workspaceElementRef])

  const openOverleafPanel = useCallback(() => {
    expandSidebar()
    setFilesPanelMode('overleaf')
  }, [expandSidebar])

  return {
    filesCollapsed,
    setFilesCollapsed,
    filesPanelMode,
    filesPanelModeRef,
    searchFocusRequest,
    selectSidebarView,
    openOverleafPanel,
  }
}
