import {
  App as classic_App,
  AppToaster as classic_AppToaster,
  ChatApp as classic_ChatApp,
  GroupsSection as classic_GroupsSection,
  Rail as classic_Rail,
  RailEmptyCard as classic_RailEmptyCard,
  RailProgress as classic_RailProgress,
  RailProgressRow as classic_RailProgressRow,
  RecentSection as classic_RecentSection,
  TabsApp as classic_TabsApp,
  TagsSection as classic_TagsSection,
  TopBar as classic_TopBar,
  Welcome as classic_Welcome,
  WindowControls as classic_WindowControls,
} from '@renderer/themes/classic/parts/app'
import {
  App as glass_App,
  AppToaster as glass_AppToaster,
  ChatApp as glass_ChatApp,
  GroupsSection as glass_GroupsSection,
  Rail as glass_Rail,
  RailEmptyCard as glass_RailEmptyCard,
  RailProgress as glass_RailProgress,
  RailProgressRow as glass_RailProgressRow,
  RecentSection as glass_RecentSection,
  TabsApp as glass_TabsApp,
  TagsSection as glass_TagsSection,
  TopBar as glass_TopBar,
  Welcome as glass_Welcome,
  WindowControls as glass_WindowControls,
} from '@renderer/themes/glass/parts/app'
import { pairParts } from '@renderer/themes/pairParts'

export const Welcome = pairParts(classic_Welcome, glass_Welcome)

export const App = pairParts(classic_App, glass_App)

export const AppToaster = pairParts(classic_AppToaster, glass_AppToaster)

export const ChatApp = pairParts(classic_ChatApp, glass_ChatApp)

export const GroupsSection = pairParts(classic_GroupsSection, glass_GroupsSection)

export const Rail = pairParts(classic_Rail, glass_Rail)

export const RailEmptyCard = pairParts(classic_RailEmptyCard, glass_RailEmptyCard)

export const RailProgress = pairParts(classic_RailProgress, glass_RailProgress)

export const RailProgressRow = pairParts(classic_RailProgressRow, glass_RailProgressRow)

export const RecentSection = pairParts(classic_RecentSection, glass_RecentSection)

export const TabsApp = pairParts(classic_TabsApp, glass_TabsApp)

export const TagsSection = pairParts(classic_TagsSection, glass_TagsSection)

export const TopBar = pairParts(classic_TopBar, glass_TopBar)

export const WindowControls = pairParts(classic_WindowControls, glass_WindowControls)
