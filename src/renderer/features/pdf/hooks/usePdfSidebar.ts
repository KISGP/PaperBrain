import type React from 'react'
import { type SidebarTab } from '@renderer/features/pdf/components/PdfSidebar'
import { startPanelResize, usePanelCollapse } from '@renderer/features/pdf/lib/panelFx'
import { useCallback, useRef, useState } from 'react'

/**
 * @description 管理侧栏宽度、标签和关闭动画。
 */
export function usePdfSidebar(ready: boolean) {
  const [sidebarPhase, setSidebarPhase] = useState<'closed' | 'open' | 'closing'>('closed')
  const sidebarOpen = sidebarPhase === 'open'
  const [sidebarTab, setSidebarTab] = useState<SidebarTab>('thumbs')
  const sidebarRef = useRef<HTMLDivElement>(null)
  // 侧栏手动调宽（拖右缘）：拖动期间冻结 fit 重算（调宽不改 PDF 大小）
  const [sidebarW, setSidebarW] = useState(220)
  const sidebarWRef = useRef(220)
  sidebarWRef.current = sidebarW
  const sidebarResizingRef = useRef(false)
  /**
   * 拖拽侧栏右缘调宽：直接写 style.width（不走 gsap），期间冻结 applyFit。
   *  下限 230：标注操作条含计数的确认态在最窄档也要单行放得下；松手不触发 applyFit（PDF 尺寸只在显式 fit/缩放/窗口 resize 时变化）。
   */
  const startSidebarResize = (ev: React.PointerEvent) => {
    startPanelResize(ev, {
      resizeRef: sidebarResizingRef,
      widthRef: sidebarWRef,
      setWidth: setSidebarW,
      el: sidebarRef,
      min: 230,
      max: 400,
      dir: 1,
    })
  }
  const sidebarShown = sidebarOpen && ready
  // 侧边栏挤压式动效：与主界面检查器一致（gsap 宽度+透明度，内容定宽不被压扁）
  const finishSidebarClose = useCallback(() => {
    setSidebarPhase(phase => phase === 'closing'
      ? 'closed'
      : phase)
  }, [])
  usePanelCollapse(sidebarRef, sidebarShown, sidebarWRef, finishSidebarClose)
  const toggleSidebar = () => setSidebarPhase((phase) => {
    if (phase !== 'open')
      return 'open'
    return sidebarShown ? 'closing' : 'closed'
  })

  return {
    sidebarOpen,
    toggleSidebar,
    sidebarRef,
    sidebarShown,
    sidebarW,
    sidebarTab,
    setSidebarTab,
    sidebarPhase,
    startSidebarResize,
  }
}
