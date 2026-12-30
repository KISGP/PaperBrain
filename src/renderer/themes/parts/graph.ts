import {
  GraphView as classic_GraphView,
} from '@renderer/themes/classic/parts/graph'
import {
  GraphView as glass_GraphView,
} from '@renderer/themes/glass/parts/graph'
import { pairParts } from '@renderer/themes/pairParts'

export const GraphView = pairParts(classic_GraphView, glass_GraphView)
