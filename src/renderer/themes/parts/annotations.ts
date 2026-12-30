import {
  AnnotationGutter as classic_AnnotationGutter,
  AnnotationList as classic_AnnotationList,
  CardComment as classic_CardComment,
  PageContextMenu as classic_PageContextMenu,
  PageOverlayControls as classic_PageOverlayControls,
  SelectionTranslationPanel as classic_SelectionTranslationPanel,
  TextAnnotationLayer as classic_TextAnnotationLayer,
} from '@renderer/themes/classic/parts/annotations'
import {
  AnnotationGutter as glass_AnnotationGutter,
  AnnotationList as glass_AnnotationList,
  CardComment as glass_CardComment,
  PageContextMenu as glass_PageContextMenu,
  PageOverlayControls as glass_PageOverlayControls,
  SelectionTranslationPanel as glass_SelectionTranslationPanel,
  TextAnnotationLayer as glass_TextAnnotationLayer,
} from '@renderer/themes/glass/parts/annotations'
import { pairParts } from '@renderer/themes/pairParts'

export const AnnotationGutter = pairParts(classic_AnnotationGutter, glass_AnnotationGutter)

export const AnnotationList = pairParts(classic_AnnotationList, glass_AnnotationList)

export const CardComment = pairParts(classic_CardComment, glass_CardComment)

export const PageContextMenu = pairParts(classic_PageContextMenu, glass_PageContextMenu)

export const PageOverlayControls = pairParts(classic_PageOverlayControls, glass_PageOverlayControls)

export const SelectionTranslationPanel = pairParts(classic_SelectionTranslationPanel, glass_SelectionTranslationPanel)

export const TextAnnotationLayer = pairParts(classic_TextAnnotationLayer, glass_TextAnnotationLayer)
