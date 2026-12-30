import {
  constants as classic_constants,
  FloatingSelectionToolbar as classic_FloatingSelectionToolbar,
  Whiteboard as classic_Whiteboard,
  WhiteboardCanvas as classic_WhiteboardCanvas,
  WhiteboardCard as classic_WhiteboardCard,
  WhiteboardEdge as classic_WhiteboardEdge,
  WhiteboardGroup as classic_WhiteboardGroup,
  WhiteboardGuides as classic_WhiteboardGuides,
  WhiteboardSearch as classic_WhiteboardSearch,
  WhiteboardZoomControls as classic_WhiteboardZoomControls,
} from '@renderer/themes/classic/parts/whiteboard'
import {
  constants as glass_constants,
  FloatingSelectionToolbar as glass_FloatingSelectionToolbar,
  Whiteboard as glass_Whiteboard,
  WhiteboardCanvas as glass_WhiteboardCanvas,
  WhiteboardCard as glass_WhiteboardCard,
  WhiteboardEdge as glass_WhiteboardEdge,
  WhiteboardGroup as glass_WhiteboardGroup,
  WhiteboardGuides as glass_WhiteboardGuides,
  WhiteboardSearch as glass_WhiteboardSearch,
  WhiteboardZoomControls as glass_WhiteboardZoomControls,
} from '@renderer/themes/glass/parts/whiteboard'
import { pairParts } from '@renderer/themes/pairParts'

export const FloatingSelectionToolbar = pairParts(classic_FloatingSelectionToolbar, glass_FloatingSelectionToolbar)

export const Whiteboard = pairParts(classic_Whiteboard, glass_Whiteboard)

export const WhiteboardCanvas = pairParts(classic_WhiteboardCanvas, glass_WhiteboardCanvas)

export const WhiteboardCard = pairParts(classic_WhiteboardCard, glass_WhiteboardCard)

export const WhiteboardEdge = pairParts(classic_WhiteboardEdge, glass_WhiteboardEdge)

export const WhiteboardGroup = pairParts(classic_WhiteboardGroup, glass_WhiteboardGroup)

export const WhiteboardGuides = pairParts(classic_WhiteboardGuides, glass_WhiteboardGuides)

export const WhiteboardSearch = pairParts(classic_WhiteboardSearch, glass_WhiteboardSearch)

export const WhiteboardZoomControls = pairParts(classic_WhiteboardZoomControls, glass_WhiteboardZoomControls)

export const constants = pairParts(classic_constants, glass_constants)
