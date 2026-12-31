import GlassSurfaces from '@renderer/themes/glass/GlassSurfaces'
import { type ThemeLayout } from '@renderer/themes/layout'
import { TABBAR_H } from '@shared/readerTabs'
import { createElement } from 'react'

export const glass: ThemeLayout = {
  configurablePanels: false,
  toolbarBackdrop: createElement('span', { 'aria-hidden': true, 'className': 'glass-backdrop' }),
  windowEffects: createElement(GlassSurfaces),
  graphUnderRail: true,
  instantRailMenuSwitch: true,
  pdf: {
    toolbar: 'overlay',
    sidebarMargin: 8,
    fitWidthInset: 20,
    collapseViewModes: true,
  },
  latex: { editorPaddingTop: TABBAR_H, previewInset: 16, allowTabAutoHide: true },
}
