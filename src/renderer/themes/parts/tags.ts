import {
  LibraryManageDialogs as classic_LibraryManageDialogs,
  LibraryManagePage as classic_LibraryManagePage,
  TagView as classic_TagView,
  VenueTags as classic_VenueTags,
} from '@renderer/themes/classic/parts/tags'
import {
  LibraryManageDialogs as glass_LibraryManageDialogs,
  LibraryManagePage as glass_LibraryManagePage,
  TagView as glass_TagView,
  VenueTags as glass_VenueTags,
} from '@renderer/themes/glass/parts/tags'
import { pairParts } from '@renderer/themes/pairParts'

export const LibraryManageDialogs = pairParts(classic_LibraryManageDialogs, glass_LibraryManageDialogs)

export const LibraryManagePage = pairParts(classic_LibraryManagePage, glass_LibraryManagePage)

export const TagView = pairParts(classic_TagView, glass_TagView)

export const VenueTags = pairParts(classic_VenueTags, glass_VenueTags)
