import {
  CloudDocsAccountCard as classic_CloudDocsAccountCard,
  CloudDocsActions as classic_CloudDocsActions,
  CloudDocsLayout as classic_CloudDocsLayout,
  FeishuDocs as classic_FeishuDocs,
  FeishuFolderPicker as classic_FeishuFolderPicker,
  FeishuSettings as classic_FeishuSettings,
  FeishuWiki as classic_FeishuWiki,
  GoogleDocsPage as classic_GoogleDocsPage,
  GoogleDocsSettings as classic_GoogleDocsSettings,
  InfiniteListStates as classic_InfiniteListStates,
  TencentDocsPage as classic_TencentDocsPage,
  TencentDocsSettings as classic_TencentDocsSettings,
} from '@renderer/themes/classic/parts/cloudDocs'
import {
  CloudDocsAccountCard as glass_CloudDocsAccountCard,
  CloudDocsActions as glass_CloudDocsActions,
  CloudDocsLayout as glass_CloudDocsLayout,
  FeishuDocs as glass_FeishuDocs,
  FeishuFolderPicker as glass_FeishuFolderPicker,
  FeishuSettings as glass_FeishuSettings,
  FeishuWiki as glass_FeishuWiki,
  GoogleDocsPage as glass_GoogleDocsPage,
  GoogleDocsSettings as glass_GoogleDocsSettings,
  InfiniteListStates as glass_InfiniteListStates,
  TencentDocsPage as glass_TencentDocsPage,
  TencentDocsSettings as glass_TencentDocsSettings,
} from '@renderer/themes/glass/parts/cloudDocs'
import { pairParts } from '@renderer/themes/pairParts'

export const CloudDocsAccountCard = pairParts(classic_CloudDocsAccountCard, glass_CloudDocsAccountCard)

export const InfiniteListStates = pairParts(classic_InfiniteListStates, glass_InfiniteListStates)

export const CloudDocsActions = pairParts(classic_CloudDocsActions, glass_CloudDocsActions)

export const FeishuDocs = pairParts(classic_FeishuDocs, glass_FeishuDocs)

export const FeishuFolderPicker = pairParts(classic_FeishuFolderPicker, glass_FeishuFolderPicker)

export const FeishuSettings = pairParts(classic_FeishuSettings, glass_FeishuSettings)

export const FeishuWiki = pairParts(classic_FeishuWiki, glass_FeishuWiki)

export const GoogleDocsPage = pairParts(classic_GoogleDocsPage, glass_GoogleDocsPage)

export const GoogleDocsSettings = pairParts(classic_GoogleDocsSettings, glass_GoogleDocsSettings)

export const TencentDocsPage = pairParts(classic_TencentDocsPage, glass_TencentDocsPage)

export const TencentDocsSettings = pairParts(classic_TencentDocsSettings, glass_TencentDocsSettings)

export const CloudDocsLayout = pairParts(classic_CloudDocsLayout, glass_CloudDocsLayout)
