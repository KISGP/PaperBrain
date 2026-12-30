import {
  ExcalidrawCanvas as classic_ExcalidrawCanvas,
} from '@renderer/themes/classic/parts/excalidraw'
import {
  ExcalidrawCanvas as glass_ExcalidrawCanvas,
} from '@renderer/themes/glass/parts/excalidraw'
import { pairParts } from '@renderer/themes/pairParts'

export const ExcalidrawCanvas = pairParts(classic_ExcalidrawCanvas, glass_ExcalidrawCanvas)
