import {
  RssView as classic_RssView,
} from '@renderer/themes/classic/parts/rss'
import {
  RssView as glass_RssView,
} from '@renderer/themes/glass/parts/rss'
import { pairParts } from '@renderer/themes/pairParts'

export const RssView = pairParts(classic_RssView, glass_RssView)
