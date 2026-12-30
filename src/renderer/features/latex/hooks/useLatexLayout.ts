import { logger } from '@renderer/lib/logger'
import { useCallback, useEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { useGridRef } from 'react-resizable-panels'

type WorkspaceMode = 'writing' | 'compare' | 'focus' | 'output'
type WorkspaceRef = React.RefObject<HTMLDivElement | null>

interface PanelWidths {
  files: number
  preview: number
}

function readWidths(key: string): PanelWidths {
  try {
    const raw = localStorage.getItem(key)
    if (raw !== null) {
      const value: unknown = JSON.parse(raw)
      if (value && typeof value === 'object' && 'files' in value && 'preview' in value
        && typeof value.files === 'number' && value.files > 0 && value.files < 100
        && typeof value.preview === 'number' && value.preview > 0 && value.preview < 100) {
        return { files: value.files, preview: value.preview }
      }
      logger().warn('LaTeX 分栏宽度无效，使用默认布局。')
    }
  }
  catch (error) {
    logger().warn(`读取 LaTeX 分栏宽度失败：${String(error)}`)
  }
  return { files: 18, preview: 50 }
}

// 中途反向时把当前像素列宽换回网格的比例单位，保留分隔线的自动宽度。
function currentColumns(grid: HTMLElement): string {
  const tracks = getComputedStyle(grid).gridTemplateColumns.split(' ')
  const first = Number.parseFloat(tracks[0])
  const last = Number.parseFloat(tracks[tracks.length - 1])
  if (!(first + last > 0) || (tracks.length !== 2 && tracks.length !== 3))
    return grid.style.gridTemplateColumns
  const ratio = first * 100 / (first + last)
  const separator = tracks.length === 3
    ? ' auto '
    : ' '
  return `minmax(0, ${ratio}fr)${separator}minmax(0, ${100 - ratio}fr)`
}

function usePanelMotion(workspaceElementRef: WorkspaceRef, modeRef: React.RefObject<WorkspaceMode>, appliedModeRef: React.RefObject<WorkspaceMode>) {
  const transitionRef = useRef<ViewTransition | null>(null)
  const widthAnimationsRef = useRef<Animation[]>([])
  useEffect(() => () => {
    widthAnimationsRef.current.forEach(animation => animation.cancel())
    transitionRef.current?.skipTransition()
    transitionRef.current = null
  }, [])
  const transitionPanel = useCallback((panel: 'files' | 'proof' | 'focus' | 'preview-focus', update: () => void, animate = true) => {
    const workspace = workspaceElementRef.current
    // 侧栏操作不能取消尚未应用的预览或专注模式更新。
    if (!workspace || (panel === 'files' && modeRef.current !== appliedModeRef.current)) {
      update()
      return
    }
    transitionRef.current?.skipTransition()
    transitionRef.current = null
    delete workspace.dataset.panelMotion
    const previousAnimations = widthAnimationsRef.current
    widthAnimationsRef.current = []
    if (!animate || !document.startViewTransition || document.hidden
      || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      previousAnimations.forEach(animation => animation.cancel())
      update()
      return
    }
    // 专注预览只改变预览层的边界，网格保持原宽度。
    const previewFocus = panel === 'preview-focus'
    const grids = previewFocus
      ? []
      : Array.from(workspace.querySelectorAll<HTMLElement>('.latex-layout-grid'))
    const previous = grids.map(grid => grid.getAnimations().some(animation => previousAnimations.includes(animation))
      ? currentColumns(grid)
      : grid.style.gridTemplateColumns)
    const padding = previewFocus
      ? ''
      : getComputedStyle(workspace).paddingInlineStart
    previousAnimations.forEach(animation => animation.cancel())
    const filesOpen = workspace.querySelector('.latex-navigation[data-collapsed="false"]')
    const proofOpen = appliedModeRef.current === 'compare' || appliedModeRef.current === 'output'
    const opening = (panel === 'files' && !filesOpen)
      || (panel === 'proof' && !proofOpen)
      || (panel === 'focus' && appliedModeRef.current === 'focus')
    workspace.dataset.panelMotion = opening ? 'open' : panel
    const transition = document.startViewTransition({
      types: ['latex-panels'],
      update: () => {
        if (transitionRef.current === transition) {
          // 浏览器在回调结束时捕获新快照，面板必须在此之前挂载完成。
          // eslint-disable-next-line react/dom-no-flush-sync
          flushSync(update)
          if (previewFocus)
            return
          const timing = { duration: 220, easing: 'cubic-bezier(0.23, 1, 0.32, 1)' }
          const targetPadding = getComputedStyle(workspace).paddingInlineStart
          const proof = workspace.querySelector<HTMLElement>('.latex-proof')
          const proofWidth = proof?.clientWidth
          if (padding !== targetPadding) {
            widthAnimationsRef.current.push(workspace.animate({
              paddingInline: [padding, targetPadding],
            }, timing))
          }
          grids.forEach((grid, index) => {
            const target = grid.style.gridTemplateColumns
            if (previous[index] === target)
              return
            // 动画只改变网格分配的空间，预览按最终宽度绘制，避免逐帧重绘 PDF。
            if (proof && proofWidth && grid === grids[1]) {
              const width = `${proofWidth}px`
              widthAnimationsRef.current.push(proof.animate({
                width: [width, width],
              }, timing))
            }
            widthAnimationsRef.current.push(grid.animate({
              gridTemplateColumns: [previous[index], target],
            }, timing))
          })
        }
      },
    })
    transitionRef.current = transition
    void transition.ready.catch((error) => {
      if (!(error instanceof DOMException && error.name === 'AbortError'))
        logger().warn(`[latex] 面板动画未播放：${String(error)}`)
    })
    const cleanup = () => {
      if (transitionRef.current === transition) {
        transitionRef.current = null
        delete workspace.dataset.panelMotion
      }
    }
    void transition.finished.then(cleanup, (error) => {
      cleanup()
      logger().error(`[latex] 面板切换失败：${String(error)}`)
    })
  }, [appliedModeRef, modeRef, workspaceElementRef])
  return transitionPanel
}

/**
 * @description 管理写作区的分栏、面板切换和退出临时视图时的布局恢复。
 */
export function useLatexLayout(workspaceElementRef: WorkspaceRef, paperId: string, workspaceRoot: string) {
  const key = `pb:latexLayout:${encodeURIComponent(paperId)}:${encodeURIComponent(workspaceRoot)}`
  const [initial] = useState(() => readWidths(key))
  const widthsRef = useRef(initial)
  const rememberWidth = (panel: keyof PanelWidths, width: number) => {
    if (!(width > 0 && width < 100) || widthsRef.current[panel] === width)
      return
    widthsRef.current = { ...widthsRef.current, [panel]: width }
    try {
      localStorage.setItem(key, JSON.stringify(widthsRef.current))
    }
    catch (error) {
      logger().warn(`保存 LaTeX 分栏宽度失败：${String(error)}`)
    }
  }
  const workspaceGridRef = useGridRef()
  const comparisonGridRef = useGridRef()
  const [mode, setMode] = useState<WorkspaceMode>('writing')
  const modeRef = useRef(mode)
  const [retainedPreviewWidth, setRetainedPreviewWidth] = useState(0)
  useEffect(() => {
    if (!retainedPreviewWidth || mode === 'output')
      return
    const timer = window.setTimeout(setRetainedPreviewWidth, 30_000, 0)
    return () => window.clearTimeout(timer)
  }, [mode, retainedPreviewWidth])
  const beforeFocusModeRef = useRef<typeof mode>('writing')
  const beforeOutputRef = useRef<typeof mode>('writing')
  const outputCollapsed = mode !== 'output'
  const focused = mode === 'focus'
  const expanded = mode === 'compare' || mode === 'output'
  const beforeFocusRef = useRef<Record<string, number> | undefined>(undefined)
  const appliedModeRef = useRef(mode)
  const applyMode = useCallback((next: typeof mode) => {
    const current = appliedModeRef.current
    const grid = workspaceGridRef.current
    if (!grid || current === next)
      return
    if (next === 'focus')
      beforeFocusModeRef.current = current
    if (next === 'output' && current !== 'focus')
      beforeOutputRef.current = current
    appliedModeRef.current = next
    // 收起时保留原宽度，避免零宽视口清空已绘制的页面。
    if (next === 'compare')
      setRetainedPreviewWidth(0)
    else if (current === 'compare')
      setRetainedPreviewWidth(workspaceElementRef.current?.querySelector('.latex-proof')?.clientWidth ?? 0)
    if (next === 'focus') {
      beforeFocusRef.current = grid.getLayout().columns
      grid.setLayout({
        columns: { files: 0, content: 100 },
      })
    }
    else if (current === 'focus') {
      grid.setLayout({ columns: beforeFocusRef.current })
    }
    const wasOpen = current === 'compare' || current === 'output'
    const open = next === 'compare' || next === 'output'
    if (wasOpen !== open) {
      const preview = open ? widthsRef.current.preview : 0
      comparisonGridRef.current?.setLayout({
        columns: { editor: 100 - preview, preview },
      })
    }
    setMode(next)
  }, [comparisonGridRef, workspaceElementRef, workspaceGridRef])
  const transitionPanel = usePanelMotion(workspaceElementRef, modeRef, appliedModeRef)
  const switchMode = useCallback((next: typeof mode, animate = true) => {
    if (!workspaceGridRef.current || modeRef.current === next)
      return
    modeRef.current = next
    const focusChange = next === 'focus' || appliedModeRef.current === 'focus'
    transitionPanel(focusChange ? 'focus' : 'proof', () => applyMode(next), animate)
  }, [applyMode, transitionPanel, workspaceGridRef])
  const leaveFocus = useCallback(() => switchMode(beforeFocusModeRef.current, false), [switchMode])
  const toggleFocus = () => switchMode(modeRef.current === 'focus'
    ? beforeFocusModeRef.current
    : 'focus')
  const toggleOutputPanel = () => switchMode(modeRef.current === 'output'
    ? beforeOutputRef.current
    : 'output')
  const togglePreview = () => switchMode(modeRef.current === 'compare'
    ? 'writing'
    : 'compare')
  const revealPreview = useCallback(() => switchMode('compare'), [switchMode])
  return {
    workspaceGridRef,
    comparisonGridRef,
    mode,
    retainedPreviewWidth,
    initialFilesWidth: initial.files,
    rememberWidth,
    outputCollapsed,
    focused,
    expanded,
    switchMode,
    transitionPanel,
    leaveFocus,
    toggleFocus,
    toggleOutputPanel,
    togglePreview,
    revealPreview,
  }
}
