import {
  AnnColors as classic_AnnColors,
  CustomSchemeDialog as classic_CustomSchemeDialog,
  EasyScholarSettings as classic_EasyScholarSettings,
  ExtractModelsSettings as classic_ExtractModelsSettings,
  FontPicker as classic_FontPicker,
  GoogleFontDialog as classic_GoogleFontDialog,
  index as classic_index,
  LatexShortcuts as classic_LatexShortcuts,
  MdShortcuts as classic_MdShortcuts,
  PastedImageCleanupDialog as classic_PastedImageCleanupDialog,
  SearchSources as classic_SearchSources,
  Settings as classic_Settings,
  SidebarSection as classic_SidebarSection,
  StorageLocation as classic_StorageLocation,
  ThemeSchemeSelect as classic_ThemeSchemeSelect,
  ThemeSection as classic_ThemeSection,
  ui as classic_ui,
} from '@renderer/themes/classic/parts/settings'
import {
  AnnColors as glass_AnnColors,
  CustomSchemeDialog as glass_CustomSchemeDialog,
  EasyScholarSettings as glass_EasyScholarSettings,
  ExtractModelsSettings as glass_ExtractModelsSettings,
  FontPicker as glass_FontPicker,
  GoogleFontDialog as glass_GoogleFontDialog,
  index as glass_index,
  LatexShortcuts as glass_LatexShortcuts,
  MdShortcuts as glass_MdShortcuts,
  PastedImageCleanupDialog as glass_PastedImageCleanupDialog,
  SearchSources as glass_SearchSources,
  Settings as glass_Settings,
  SidebarSection as glass_SidebarSection,
  StorageLocation as glass_StorageLocation,
  ThemeSchemeSelect as glass_ThemeSchemeSelect,
  ThemeSection as glass_ThemeSection,
  ui as glass_ui,
} from '@renderer/themes/glass/parts/settings'
import { pairParts } from '@renderer/themes/pairParts'

export const ui = pairParts(classic_ui, glass_ui)

export const Settings = pairParts(classic_Settings, glass_Settings)

export const index = pairParts(classic_index, glass_index)

export const StorageLocation = pairParts(classic_StorageLocation, glass_StorageLocation)

export const CustomSchemeDialog = pairParts(classic_CustomSchemeDialog, glass_CustomSchemeDialog)

export const FontPicker = pairParts(classic_FontPicker, glass_FontPicker)

export const GoogleFontDialog = pairParts(classic_GoogleFontDialog, glass_GoogleFontDialog)

export const SidebarSection = pairParts(classic_SidebarSection, glass_SidebarSection)

export const ThemeSchemeSelect = pairParts(classic_ThemeSchemeSelect, glass_ThemeSchemeSelect)

export const ThemeSection = pairParts(classic_ThemeSection, glass_ThemeSection)

export const MdShortcuts = pairParts(classic_MdShortcuts, glass_MdShortcuts)

export const PastedImageCleanupDialog = pairParts(classic_PastedImageCleanupDialog, glass_PastedImageCleanupDialog)

export const ExtractModelsSettings = pairParts(classic_ExtractModelsSettings, glass_ExtractModelsSettings)

export const LatexShortcuts = pairParts(classic_LatexShortcuts, glass_LatexShortcuts)

export const AnnColors = pairParts(classic_AnnColors, glass_AnnColors)

export const EasyScholarSettings = pairParts(classic_EasyScholarSettings, glass_EasyScholarSettings)

export const SearchSources = pairParts(classic_SearchSources, glass_SearchSources)
