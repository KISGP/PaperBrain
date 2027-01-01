import { type ThemeLayout } from '@renderer/themes/layout'
import Surface from '@renderer/themes/Surface'
import { TABBAR_H } from '@shared/readerTabs'
import { createElement } from 'react'
import RailIndicator from './RailIndicator'

export const glass: ThemeLayout = {
  configurablePanels: false,
  toolbarBackdrop: variant => createElement('span', { 'aria-hidden': true, 'className': 'glass-backdrop' }, createElement(Surface, { variant })),
  graphUnderRail: true,
  instantRailMenuSwitch: true,
  expandRailOnClick: true,
  railIndicator: (index, order) => createElement(RailIndicator, { key: order, index }),
  pdf: {
    toolbar: 'overlay',
    sidebarMargin: 8,
    fitWidthInset: 20,
    collapseViewModes: true,
  },
  latex: { editorPaddingTop: TABBAR_H, previewInset: 16, allowTabAutoHide: true },
}
