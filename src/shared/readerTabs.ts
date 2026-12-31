import { type BackendEventPayload, type ShellEventPayload } from '@shared/events'

/**
 * @description 阅读窗标签栏高度，单位为设备独立像素。
 */
export const TABBAR_H = 44

/**
 * @description 阅读窗外部页签可用的图标标识。
 */
export const EXTERNAL_TAB_ICON = {
  feishu: 'feishu',
  tencent: 'tencent',
} as const

/**
 * @description 外部页签图标的取值。
 */
export type ExternalTabIcon = (typeof EXTERNAL_TAB_ICON)[keyof typeof EXTERNAL_TAB_ICON]

/**
 * @description 页签图标来源：真实附件文件名或外部图标标识。
 */
export type ReaderTabIcon
  = | { kind: 'file', fileName: string }
    | { kind: 'external', id: ExternalTabIcon }

/**
 * @description 阅读窗标签栏中的单个标签。
 */
export interface ReaderTabItem {
  /** 标签标识。 */
  id: string
  /** 页签标题。 */
  title: string
  /** 页签图标。 */
  icon: ReaderTabIcon
  /** 是否为当前焦点标签。 */
  active: boolean
  /** 是否正在初始化外部文档视图。 */
  loading: boolean
  /** 所属论文 id；外部页签无所属论文时缺省。 */
  paperId?: string
  /** LaTeX 工作区根目录；存在即 LaTeX 工作区标签。 */
  latexWorkspace?: string
}

/**
 * @description 阅读窗分屏的左右槽位。
 */
export type SplitSlot = 'left' | 'right'

/**
 * @description 阅读窗的分屏状态。
 */
export interface ShellSplit {
  /** 左槽标签标识。 */
  leftId: string
  /** 右槽标签标识。 */
  rightId: string
  /** 焦点所在槽位。 */
  focusedSlot: SplitSlot
  /** 左槽占可用宽度的比例。 */
  ratio: number
}

/**
 * @description 主进程定向发送的阅读窗标签列表事件。
 */
export const TABS_CHANGED_EVENT = 'tabs-changed'

/**
 * @description 标签列表事件的完整快照。
 */
export interface TabsChangedPayload {
  /** 标签是否由独立的顶部视图承载。 */
  overlay: boolean
  /** 依照标签栏顺序排列的标签。 */
  tabs: ReaderTabItem[]
  /** 分屏状态，未分屏时为 null。 */
  split: ShellSplit | null
}

/**
 * @description 事件通道载荷类型：标签快照优先，业务事件查 BackendEventPayload，壳/窗口通道查
 *   ShellEventPayload，未登记的名字回落 unknown。
 */
export type ReaderTabEventPayload<Event extends string>
  = Event extends typeof TABS_CHANGED_EVENT
    ? TabsChangedPayload
    : Event extends keyof BackendEventPayload
      ? BackendEventPayload[Event]
      : Event extends keyof ShellEventPayload
        ? ShellEventPayload[Event]
        : unknown
