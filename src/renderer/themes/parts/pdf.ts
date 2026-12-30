import {
  FindBar as classic_FindBar,
  FindHighlightLayer as classic_FindHighlightLayer,
  FormulaPanel as classic_FormulaPanel,
  LinkPreview as classic_LinkPreview,
  Outline as classic_Outline,
  PageView as classic_PageView,
  PdfReader as classic_PdfReader,
  PdfSidebar as classic_PdfSidebar,
  PdfToolbar as classic_PdfToolbar,
  PenMenu as classic_PenMenu,
  PenSlider as classic_PenSlider,
  Thumbnails as classic_Thumbnails,
  useAnnotationTools as classic_useAnnotationTools,
  useThemeMenu as classic_useThemeMenu,
  ZoomControls as classic_ZoomControls,
} from '@renderer/themes/classic/parts/pdf'
import {
  FindBar as glass_FindBar,
  FindHighlightLayer as glass_FindHighlightLayer,
  FormulaPanel as glass_FormulaPanel,
  LinkPreview as glass_LinkPreview,
  Outline as glass_Outline,
  PageView as glass_PageView,
  PdfReader as glass_PdfReader,
  PdfSidebar as glass_PdfSidebar,
  PdfToolbar as glass_PdfToolbar,
  PenMenu as glass_PenMenu,
  PenSlider as glass_PenSlider,
  Thumbnails as glass_Thumbnails,
  useAnnotationTools as glass_useAnnotationTools,
  useThemeMenu as glass_useThemeMenu,
  ZoomControls as glass_ZoomControls,
} from '@renderer/themes/glass/parts/pdf'
import { pairParts } from '@renderer/themes/pairParts'

export const FindBar = pairParts(classic_FindBar, glass_FindBar)

export const FindHighlightLayer = pairParts(classic_FindHighlightLayer, glass_FindHighlightLayer)

export const FormulaPanel = pairParts(classic_FormulaPanel, glass_FormulaPanel)

export const LinkPreview = pairParts(classic_LinkPreview, glass_LinkPreview)

export const Outline = pairParts(classic_Outline, glass_Outline)

export const PageView = pairParts(classic_PageView, glass_PageView)

export const PdfReader = pairParts(classic_PdfReader, glass_PdfReader)

export const PdfSidebar = pairParts(classic_PdfSidebar, glass_PdfSidebar)

export const PdfToolbar = pairParts(classic_PdfToolbar, glass_PdfToolbar)

export const Thumbnails = pairParts(classic_Thumbnails, glass_Thumbnails)

export const PenMenu = pairParts(classic_PenMenu, glass_PenMenu)

export const PenSlider = pairParts(classic_PenSlider, glass_PenSlider)

export const useAnnotationTools = pairParts(classic_useAnnotationTools, glass_useAnnotationTools)

export const useThemeMenu = pairParts(classic_useThemeMenu, glass_useThemeMenu)

export const ZoomControls = pairParts(classic_ZoomControls, glass_ZoomControls)
