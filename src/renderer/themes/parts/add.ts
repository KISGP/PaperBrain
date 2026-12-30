import {
  Add as classic_Add,
  fields as classic_fields,
  PdfPanel as classic_PdfPanel,
  QueuePanel as classic_QueuePanel,
  WebPanel as classic_WebPanel,
} from '@renderer/themes/classic/parts/add'
import {
  Add as glass_Add,
  fields as glass_fields,
  PdfPanel as glass_PdfPanel,
  QueuePanel as glass_QueuePanel,
  WebPanel as glass_WebPanel,
} from '@renderer/themes/glass/parts/add'
import { pairParts } from '@renderer/themes/pairParts'

export const Add = pairParts(classic_Add, glass_Add)

export const fields = pairParts(classic_fields, glass_fields)

export const PdfPanel = pairParts(classic_PdfPanel, glass_PdfPanel)

export const QueuePanel = pairParts(classic_QueuePanel, glass_QueuePanel)

export const WebPanel = pairParts(classic_WebPanel, glass_WebPanel)
