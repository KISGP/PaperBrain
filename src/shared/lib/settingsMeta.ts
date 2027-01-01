/**
 * @description 设置默认值、合法区间与档位的唯一事实源：主进程读写、渲染层设置页控件
 * 与消费端回落全部同源，禁止各侧手抄字面量。
 */

export const UI_FONT_SIZE = {
  def: 16,
  options: [14, 16, 18, 20],
} as const

/** 侧栏展开宽度，单位为 rem。 */
export const RAIL_WIDTH = { def: 12.5, min: 12.5, max: 36 } as const

/** 侧边栏最近访问条数上限。 */
export const SIDEBAR_RECENT_LIMIT = { def: 5, min: 1, max: 50 } as const

/** 应用外观风格，与明暗和配色分开存储。 */
export const UI_STYLE = {
  def: 'glass',
  options: [
    { value: 'classic', label: '经典' },
    { value: 'glass', label: '玻璃' },
  ],
} as const

export type UiStyle = typeof UI_STYLE.options[number]['value']

/**
 * @description 判断应用主题是否为受支持的风格。
 */
export function isUiStyle(value: unknown): value is UiStyle {
  return UI_STYLE.options.some(option => option.value === value)
}

/** 界面动效模式。 */
export const UI_MOTION = {
  def: 'system',
  options: ['system', 'full', 'reduce'],
} as const

/** 点击论文时默认保持详情栏的开合状态。 */
export const DEFAULT_INSPECTOR_AUTO_OPEN = false

/**
 * @description 解析点击论文时自动展开详情栏的偏好。
 * @param value 原始设置值。
 * @returns 有效的布尔值或默认值。
 */
export function normalizeInspectorAutoOpen(value: unknown): boolean {
  return typeof value === 'boolean'
    ? value
    : DEFAULT_INSPECTOR_AUTO_OPEN
}

/** 主窗口论文详情栏的显示方式。 */
export const INSPECTOR_MODE = {
  def: 'overlay',
  options: [
    { value: 'overlay', label: '浮窗' },
    { value: 'push', label: '挤压' },
  ],
} as const

/** 论文详情栏显示方式。 */
export type InspectorMode = typeof INSPECTOR_MODE.options[number]['value']

/**
 * @description 从显示选项解析详情栏设置，旧配置默认使用浮窗。
 * @param value 原始设置值。
 * @returns 支持的显示方式或默认值。
 */
export function normalizeInspectorMode(value: unknown): InspectorMode {
  return INSPECTOR_MODE.options.find(option => option.value === value)?.value ?? INSPECTOR_MODE.def
}

/** 词句收藏布局，独立于论文列表。 */
export const WORDBOOK_LAYOUT = {
  def: 'list',
  options: [
    { value: 'list', label: '单列' },
    { value: 'grid', label: '网格' },
  ],
} as const

/** 词句收藏布局。 */
export type WordbookLayout = typeof WORDBOOK_LAYOUT.options[number]['value']

/**
 * @description 解析词句收藏布局，旧配置缺省使用单列。
 * @param value 原始布局设置。
 * @returns 支持的布局或默认布局。
 */
export function normalizeWordbookLayout(value: unknown): WordbookLayout {
  return WORDBOOK_LAYOUT.options.find(option => option.value === value)?.value ?? WORDBOOK_LAYOUT.def
}

/** 界面根字号。 */
export type UiFontSize = typeof UI_FONT_SIZE.options[number]

/** 界面动效设置。 */
export type UiMotionSetting = typeof UI_MOTION.options[number]

/** 明暗主题切换效果。 */
export const THEME_TRANSITION = {
  def: 'off',
  options: [
    { value: 'off', label: '关闭' },
    { value: 'liquid-glass', label: '昼夜光带' },
  ],
} as const

/** 明暗主题切换效果设置。 */
export type ThemeTransitionSetting = typeof THEME_TRANSITION.options[number]['value']

/**
 * @description 归一化明暗主题切换效果设置。
 * @param value 未验证的设置值。
 * @returns 支持的效果或默认关闭。
 */
export function normalizeThemeTransition(value: unknown): ThemeTransitionSetting {
  return THEME_TRANSITION.options.find(option => option.value === value)?.value ?? THEME_TRANSITION.def
}

/**
 * @description 仅接受界面提供的数字字号档位。
 * @param value 原始字号。
 * @returns 合法档位或默认字号。
 */
export function normalizeUiFontSize(value: unknown): UiFontSize {
  return UI_FONT_SIZE.options.find(size => size === value) ?? UI_FONT_SIZE.def
}

/**
 * @description 限制侧栏展开宽度并保留两位小数。
 * @param value 原始宽度，单位为 rem。
 * @returns 规范化宽度，非有限数或非数字回落默认值。
 */
export function normalizeRailWidth(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value))
    return RAIL_WIDTH.def
  return Number(Math.min(RAIL_WIDTH.max, Math.max(RAIL_WIDTH.min, value)).toFixed(2))
}

/**
 * @description 限制侧栏最近访问条数并取整，无效值回落默认值。
 * @param value 原始条数设置。
 * @returns 合法的最近访问条数。
 */
export function normalizeSidebarRecentLimit(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value))
    return SIDEBAR_RECENT_LIMIT.def
  return Math.min(SIDEBAR_RECENT_LIMIT.max, Math.max(SIDEBAR_RECENT_LIMIT.min, Math.trunc(value)))
}

/**
 * @description 校验界面动效模式。
 * @param value 原始动效设置。
 * @returns 合法模式或默认模式。
 */
export function normalizeUiMotion(value: unknown): UiMotionSetting {
  return UI_MOTION.options.find(mode => mode === value) ?? UI_MOTION.def
}

/** 提取池：区域渲染与业务提取并行工作进程数区间。 */
export const EXTRACT_CONCURRENCY = { def: 1, min: 1, max: 4 } as const

/** 检测池：版面检测并行工作进程数区间。 */
export const DETECT_CONCURRENCY = { def: 2, min: 1, max: 4 } as const

/** 翻译并发闸档位：设置页选项清单，区间随首尾派生。 */
export const TRANSLATE_CONCURRENCY_GEARS = [1, 2, 4, 8] as const

/** 翻译并发闸容量区间（全局 LLM 请求同时上限，跨论文共享）。 */
export const TRANSLATE_CONCURRENCY = {
  def: 4,
  min: TRANSLATE_CONCURRENCY_GEARS[0],
  max: TRANSLATE_CONCURRENCY_GEARS[TRANSLATE_CONCURRENCY_GEARS.length - 1],
} as const

/** 搜索缓存 TTL（分钟）默认值，0 表示不缓存。 */
export const SEARCH_CACHE_TTL_DEF = 5

/** 翻译缓存 TTL（分钟）默认值，0 表示永不过期。 */
export const TRANSLATE_CACHE_TTL_DEF = 30

/**
 * @description LaTeX 临时预览保留天数可选值。
 */
export const LATEX_PREVIEW_RETENTION_DAYS = [1, 7, 30] as const

/**
 * @description LaTeX 临时预览保留天数默认值。
 */
export const LATEX_PREVIEW_RETENTION_DEFAULT = 7

/**
 * @description Overleaf 自动同步间隔分钟档位：设置页与工作区设置弹窗共用选项清单。
 */
export const LATEX_OVERLEAF_AUTO_SYNC_MINUTES = [1, 5, 15, 30] as const

/**
 * @description Overleaf 自动同步间隔默认值（分钟）。
 */
export const LATEX_OVERLEAF_AUTO_SYNC_MINUTES_DEFAULT = 5

/**
 * @description 把任意值归一到档位清单中的合法档位，不在清单内时回落默认值。
 * @param v 原始值（可能来自设置 JSON 的任意类型）。
 * @param gears 合法档位清单。
 * @param def 回落默认值。
 * @returns 清单内的档位值。
 */
export function pickGear(v: unknown, gears: readonly number[], def: number): number {
  const n = Number(v)
  return gears.includes(n)
    ? n
    : def
}

/**
 * @description 把任意值钳制到 [min, max] 整数区间，非有限数回落默认值。
 * @param v 原始值（可能来自设置 JSON 的任意类型）。
 * @param range 合法区间与默认值。
 * @returns 钳制后的整数。
 */
export function clampRange(
  v: unknown,
  range: { def: number, min: number, max: number },
): number {
  const n = Math.round(Number(v))
  if (!Number.isFinite(n))
    return range.def
  return Math.min(range.max, Math.max(range.min, n))
}
