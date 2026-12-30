import {
  AdvancedPanel as classic_AdvancedPanel,
  LocalSearch as classic_LocalSearch,
  LocalSearchResults as classic_LocalSearchResults,
  NetSearch as classic_NetSearch,
  PreviewDrawer as classic_PreviewDrawer,
  SearchAbstract as classic_SearchAbstract,
  SearchSkeleton as classic_SearchSkeleton,
  sources as classic_sources,
} from '@renderer/themes/classic/parts/search'
import {
  AdvancedPanel as glass_AdvancedPanel,
  LocalSearch as glass_LocalSearch,
  LocalSearchResults as glass_LocalSearchResults,
  NetSearch as glass_NetSearch,
  PreviewDrawer as glass_PreviewDrawer,
  SearchAbstract as glass_SearchAbstract,
  SearchSkeleton as glass_SearchSkeleton,
  sources as glass_sources,
} from '@renderer/themes/glass/parts/search'
import { pairParts } from '@renderer/themes/pairParts'

export const SearchSkeleton = pairParts(classic_SearchSkeleton, glass_SearchSkeleton)

export const LocalSearch = pairParts(classic_LocalSearch, glass_LocalSearch)

export const LocalSearchResults = pairParts(classic_LocalSearchResults, glass_LocalSearchResults)

export const AdvancedPanel = pairParts(classic_AdvancedPanel, glass_AdvancedPanel)

export const NetSearch = pairParts(classic_NetSearch, glass_NetSearch)

export const PreviewDrawer = pairParts(classic_PreviewDrawer, glass_PreviewDrawer)

export const SearchAbstract = pairParts(classic_SearchAbstract, glass_SearchAbstract)

export const sources = pairParts(classic_sources, glass_sources)
