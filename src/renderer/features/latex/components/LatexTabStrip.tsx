import * as ContextMenu from '@radix-ui/react-context-menu'
import ToolbarGroup from '@renderer/components/ui/ToolbarGroup'
import { type useLatexTabs } from '@renderer/features/latex/hooks/useLatexTabs'
import { getTabTitle } from '@renderer/features/latex/lib/latexWorkspacePaths'
import { cn } from '@renderer/lib/cn'
import { LatexTabStrip as skin } from '@renderer/themes/parts/latex'
import { MENU_PANEL_CLS, MENU_SEPARATOR_CLS, menuItemCls } from '@renderer/themes/shared/menu'
import Surface from '@renderer/themes/Surface'
import { useLayoutEffect, useRef, useState } from 'react'
import { LatexWorkspaceTab } from './LatexDockviewPanels'

export default function LatexTabStrip({ activeFile, tabs }: { activeFile: string, tabs: ReturnType<typeof useLatexTabs> }) {
  const [dropTargetFile, setDropTargetFile] = useState('')
  const { openTabs, closeFileTab, reorderOpenTabs, selectFile, closeFileTabs } = tabs
  const draggedTabRef = useRef('')
  const tabScrollRef = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const strip = tabScrollRef.current
    const active = strip?.querySelector<HTMLElement>('.latex-workspace-tab.is-active')
    if (!strip || !active)
      return
    // 只滚动标签条，避免分栏缩放时连带滚动编辑区或外层工作区。
    const reveal = () => {
      const bounds = strip.getBoundingClientRect()
      const tab = active.getBoundingClientRect()
      if (tab.left < bounds.left || tab.width > bounds.width)
        strip.scrollLeft += tab.left - bounds.left
      else if (tab.right > bounds.right)
        strip.scrollLeft += tab.right - bounds.right
    }
    reveal()
    const observer = new ResizeObserver(reveal)
    observer.observe(strip)
    observer.observe(active)
    return () => observer.disconnect()
  }, [activeFile, openTabs])
  return (
    <div className="latex-tab-strip pointer-events-auto relative isolate min-w-0" hidden={!openTabs.length}>
      <ToolbarGroup>
        <div
          ref={tabScrollRef}
          className="latex-workspace-tabs-scroll overflow-x-auto"
          onWheel={({ currentTarget, deltaY, deltaX, ctrlKey }) => {
            if (!ctrlKey && !deltaX)
              currentTarget.scrollLeft += deltaY
          }}
        >
          <div
            className={cn('flex w-max items-center', skin.container)}
            role="group"
            aria-label="打开的文件"
          >
            {openTabs.map((tab, tabIndex) => (
              <ContextMenu.Root key={tab.fileName}>
                <ContextMenu.Trigger asChild>
                  <div
                    role="presentation"
                    data-tab-file={tab.fileName}
                    draggable
                    className={cn(
                      'latex-workspace-tab-drag',
                      dropTargetFile === tab.fileName && 'is-drop-target',
                    )}
                    onDragStart={(event) => {
                      if ((event.target as HTMLElement).closest('[data-tab-close]')) {
                        event.preventDefault()
                        return
                      }
                      draggedTabRef.current = tab.fileName
                      event.dataTransfer.effectAllowed = 'move'
                      event.dataTransfer.setData('text/plain', tab.fileName)
                    }}
                    onDragOver={(event) => {
                      if (!draggedTabRef.current)
                        return
                      event.preventDefault()
                      event.dataTransfer.dropEffect = 'move'
                      setDropTargetFile(tab.fileName)
                    }}
                    onDragLeave={(event) => {
                      if (!event.currentTarget.contains(event.relatedTarget as Node | null))
                        setDropTargetFile('')
                    }}
                    onDrop={(event) => {
                      event.preventDefault()
                      const fileName = draggedTabRef.current || event.dataTransfer.getData('text/plain')
                      const bounds = event.currentTarget.getBoundingClientRect()
                      reorderOpenTabs(
                        fileName,
                        tab.fileName,
                        event.clientX >= bounds.left + bounds.width / 2,
                      )
                      draggedTabRef.current = ''
                      setDropTargetFile('')
                    }}
                    onDragEnd={() => {
                      draggedTabRef.current = ''
                      setDropTargetFile('')
                    }}
                  >
                    <LatexWorkspaceTab
                      fileName={tab.fileName}
                      previewKind={tab.previewKind}
                      title={getTabTitle(tab.fileName, openTabs)}
                      active={activeFile === tab.fileName}
                      onActivate={() => { void selectFile(tab.fileName, false) }}
                      onClose={() => { void closeFileTab(tab.fileName) }}
                    />
                  </div>
                </ContextMenu.Trigger>
                <ContextMenu.Portal>
                  <ContextMenu.Content className={MENU_PANEL_CLS}>
                    <Surface variant="menu" />
                    <ContextMenu.Item
                      disabled={tabIndex >= openTabs.length - 1}
                      className={cn(menuItemCls(false), 'data-disabled:pointer-events-none', skin.ContextMenuItem)}
                      onSelect={() => {
                        void closeFileTabs(openTabs.slice(tabIndex + 1).map(item => item.fileName))
                      }}
                    >
                      关闭右侧标签
                    </ContextMenu.Item>
                    <ContextMenu.Item
                      disabled={openTabs.length <= 1}
                      className={cn(menuItemCls(false), 'data-disabled:pointer-events-none', skin.ContextMenuItem)}
                      onSelect={() => {
                        void closeFileTabs(
                          openTabs.filter(item => item.fileName !== tab.fileName).map(item => item.fileName),
                          tab.fileName,
                        )
                      }}
                    >
                      关闭其他标签
                    </ContextMenu.Item>
                    <ContextMenu.Separator className={MENU_SEPARATOR_CLS} />
                    <ContextMenu.Item
                      className={cn(menuItemCls(false), 'data-disabled:pointer-events-none', skin.ContextMenuItem)}
                      onSelect={() => {
                        void closeFileTabs(openTabs.map(item => item.fileName))
                      }}
                    >
                      关闭所有标签
                    </ContextMenu.Item>
                  </ContextMenu.Content>
                </ContextMenu.Portal>
              </ContextMenu.Root>
            ))}
          </div>
        </div>
      </ToolbarGroup>
    </div>
  )
}
