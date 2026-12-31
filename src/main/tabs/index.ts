/**
 * @description Tabs 域出口门面：跨域消费只经此处，不得深入内部模块。
 */

export { dragEnd, dragMove, dragStart, moveTabsToNewWindow } from './drag'
export { attachmentMenuItems, buildAttachmentMenuTree } from './menus'
export { activeTab, reorderTabs, sendToShell, shells, TABBAR_H, tabOverlays, tabs } from './registry'
export { allReaderWebContents, closeAllTabs, closeExternalTabGroup, closeShellTabs, closeTab, closeTabsForPapers, destroyAll, enterSplit, exitSplit, focusDocumentOwner, focusedPaperTab, followAttachmentMove, getTabContextMenuState, isDocTabOpen, isPaperActivelyRead, markDocCloseReady, markLatexWorkspaceReady, openExternalTab, openLatexTab, openTab, readerPageReady, reloadTab, requestCloseTab, requestCloseTabs, resolveEditorCloseRequest, setDocClosedHook, setQuitting, setSplitRatio, splitPicker, splitTabs, swapSplit, visibleReadingPaperIds } from './service'
export { focusTab, loadEntry, setFocusedSlot, setPaperReadHook, syncTabOverlay, tabBarReady } from './shell'
