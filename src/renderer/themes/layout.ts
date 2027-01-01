import { classic } from '@renderer/themes/classic/layout'
import { glass } from '@renderer/themes/glass/layout'
import { useUiStyle } from '@renderer/themes/runtime'
import { type UiStyle } from '@shared/lib/settingsMeta'
import { type ReactElement } from 'react'

/**
 * @description 编辑器和预览共用滚动内容的初始留白。
 */
export function useLatexPaddingTop(): number {
  return useThemeLayout().latex.editorPaddingTop
}

/** 仅描述需要参与组件挂载或尺寸计算的差异，纯视觉差异交给主题样式。 */
export interface ThemeLayout {
  /** 是否允许用户选择主内容区圆角。 */
  configurablePanels: boolean
  /** 工具栏装饰层，不接管操作和子节点。 */
  toolbarBackdrop: ((variant: 'toolbar' | 'reading') => ReactElement) | null
  /** 图谱画布是否延伸到主导航下方。 */
  graphUnderRail: boolean
  /** 收起侧栏后，已打开的区块菜单是否随鼠标即时切换。 */
  instantRailMenuSwitch: boolean
  /** 点击收起的区块入口时展开侧栏及对应区块。 */
  expandRailOnClick: boolean
  /** 收起时跟随主导航选中项的装饰层。 */
  railIndicator: ((index: number, order: string) => ReactElement) | null
  /** 阅读器的工具栏和侧栏布局。 */
  pdf: {
    /** 工具栏位于阅读视口内或占据单独一行。 */
    toolbar: 'overlay' | 'row'
    /** 侧栏悬浮时预留两侧间距，停靠时由分栏分配宽度。 */
    sidebarMargin: number | null
    /** 适应宽度时除批注栏之外每侧保留的像素数。 */
    fitWidthInset: number
    /** 空间不足时是否允许视图切换操作进入更多菜单。 */
    collapseViewModes: boolean
  }
  /** 编辑器留白与标签栏行为。 */
  latex: {
    /** Monaco 文档首行上方的留白，单位为像素。 */
    editorPaddingTop: number
    /** PDF 适应宽度时每侧预留的像素数。 */
    previewInset: number
    /** 悬浮标签可随滚动隐藏，固定栏始终保留。 */
    allowTabAutoHide: boolean
  }
}

const layouts = { classic, glass } satisfies Record<UiStyle, ThemeLayout>

/**
 * @description 订阅当前窗口的布局策略，复用同一份应用主题状态。
 */
export function useThemeLayout(): ThemeLayout {
  return layouts[useUiStyle()]
}
