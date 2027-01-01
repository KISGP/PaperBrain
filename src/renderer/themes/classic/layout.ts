import { type ThemeLayout } from '@renderer/themes/layout'

export const classic: ThemeLayout = {
  configurablePanels: true,
  toolbarBackdrop: null,
  graphUnderRail: false,
  instantRailMenuSwitch: false,
  expandRailOnClick: false,
  railIndicator: null,
  pdf: {
    toolbar: 'row',
    sidebarMargin: null,
    fitWidthInset: 0,
    collapseViewModes: false,
  },
  latex: { editorPaddingTop: 12, previewInset: 0, allowTabAutoHide: false },
}
