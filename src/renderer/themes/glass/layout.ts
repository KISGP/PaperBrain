import GlassBackdrop from '@renderer/themes/glass/GlassBackdrop'
import { type ThemeLayout } from '@renderer/themes/layout'
import { createElement } from 'react'

export const glass: ThemeLayout = {
  configurablePanels: false,
  toolbarBackdrop: createElement(GlassBackdrop),
  pdf: { toolbar: 'overlay', sidebarMargin: 8, collapseViewModes: true },
  latex: { editorPaddingTop: 60, allowTabAutoHide: true },
}
