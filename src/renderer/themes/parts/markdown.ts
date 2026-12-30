import {
  extensions as classic_extensions,
  FindPanel as classic_FindPanel,
  MarkdownCardInput as classic_MarkdownCardInput,
  MarkdownEditor as classic_MarkdownEditor,
  MarkdownInput as classic_MarkdownInput,
  MarkdownToolbar as classic_MarkdownToolbar,
  MarkdownWordCount as classic_MarkdownWordCount,
  MarkdownZoomControls as classic_MarkdownZoomControls,
  PaperReferenceEditor as classic_PaperReferenceEditor,
  TableContextMenu as classic_TableContextMenu,
} from '@renderer/themes/classic/parts/markdown'
import {
  extensions as glass_extensions,
  FindPanel as glass_FindPanel,
  MarkdownCardInput as glass_MarkdownCardInput,
  MarkdownEditor as glass_MarkdownEditor,
  MarkdownInput as glass_MarkdownInput,
  MarkdownToolbar as glass_MarkdownToolbar,
  MarkdownWordCount as glass_MarkdownWordCount,
  MarkdownZoomControls as glass_MarkdownZoomControls,
  PaperReferenceEditor as glass_PaperReferenceEditor,
  TableContextMenu as glass_TableContextMenu,
} from '@renderer/themes/glass/parts/markdown'
import { pairParts } from '@renderer/themes/pairParts'

export const FindPanel = pairParts(classic_FindPanel, glass_FindPanel)

export const MarkdownCardInput = pairParts(classic_MarkdownCardInput, glass_MarkdownCardInput)

export const MarkdownEditor = pairParts(classic_MarkdownEditor, glass_MarkdownEditor)

export const MarkdownInput = pairParts(classic_MarkdownInput, glass_MarkdownInput)

export const MarkdownToolbar = pairParts(classic_MarkdownToolbar, glass_MarkdownToolbar)

export const MarkdownWordCount = pairParts(classic_MarkdownWordCount, glass_MarkdownWordCount)

export const MarkdownZoomControls = pairParts(classic_MarkdownZoomControls, glass_MarkdownZoomControls)

export const PaperReferenceEditor = pairParts(classic_PaperReferenceEditor, glass_PaperReferenceEditor)

export const TableContextMenu = pairParts(classic_TableContextMenu, glass_TableContextMenu)

export const extensions = pairParts(classic_extensions, glass_extensions)
