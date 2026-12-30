import {
  AddMembersPicker as classic_AddMembersPicker,
  GroupView as classic_GroupView,
} from '@renderer/themes/classic/parts/groups'
import {
  AddMembersPicker as glass_AddMembersPicker,
  GroupView as glass_GroupView,
} from '@renderer/themes/glass/parts/groups'
import { pairParts } from '@renderer/themes/pairParts'

export const AddMembersPicker = pairParts(classic_AddMembersPicker, glass_AddMembersPicker)

export const GroupView = pairParts(classic_GroupView, glass_GroupView)
