import {
  Wordbook as classic_Wordbook,
  WordbookGrid as classic_WordbookGrid,
} from '@renderer/themes/classic/parts/wordbook'
import {
  Wordbook as glass_Wordbook,
  WordbookGrid as glass_WordbookGrid,
} from '@renderer/themes/glass/parts/wordbook'
import { pairParts } from '@renderer/themes/pairParts'

export const Wordbook = pairParts(classic_Wordbook, glass_Wordbook)

export const WordbookGrid = pairParts(classic_WordbookGrid, glass_WordbookGrid)
