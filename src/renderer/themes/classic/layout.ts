import { type ThemeLayout } from '@renderer/themes/layout'

export const classic: ThemeLayout = {
  configurablePanels: true,
  toolbarBackdrop: null,
  pdf: { toolbar: 'row', sidebarMargin: null, collapseViewModes: false },
  latex: { editorPaddingTop: 12, allowTabAutoHide: false },
}
