import {
  ZoteroMigrate as classic_ZoteroMigrate,
} from '@renderer/themes/classic/parts/zotero'
import {
  ZoteroMigrate as glass_ZoteroMigrate,
} from '@renderer/themes/glass/parts/zotero'
import { pairParts } from '@renderer/themes/pairParts'

export const ZoteroMigrate = pairParts(classic_ZoteroMigrate, glass_ZoteroMigrate)
