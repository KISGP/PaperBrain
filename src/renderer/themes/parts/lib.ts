import {
  appContextMenu as classic_appContextMenu,
} from '@renderer/themes/classic/parts/lib'
import {
  appContextMenu as glass_appContextMenu,
} from '@renderer/themes/glass/parts/lib'
import { pairParts } from '@renderer/themes/pairParts'

export const appContextMenu = pairParts(classic_appContextMenu, glass_appContextMenu)
