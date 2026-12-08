/**
 * @description 配色方案唯一事实源：预设与自定义方案都由 @radix-ui/colors 的 12 级色阶映射成应用令牌；
 * 语义色在 CSS 表内全局固定。
 */

import {
  amber,
  amberDark,
  blue,
  blueDark,
  bronze,
  bronzeDark,
  brown,
  brownDark,
  crimson,
  crimsonDark,
  cyan,
  cyanDark,
  gold,
  goldDark,
  grass,
  grassDark,
  gray,
  grayDark,
  green,
  greenDark,
  indigo,
  indigoDark,
  iris,
  irisDark,
  jade,
  jadeDark,
  lime,
  limeDark,
  mauve,
  mauveDark,
  mint,
  mintDark,
  olive,
  oliveDark,
  orange,
  orangeDark,
  pink,
  pinkDark,
  plum,
  plumDark,
  purple,
  purpleDark,
  red,
  redDark,
  ruby,
  rubyDark,
  sage,
  sageDark,
  sand,
  sandDark,
  sky,
  skyDark,
  slate,
  slateDark,
  teal,
  tealDark,
  tomato,
  tomatoDark,
  violet,
  violetDark,
  yellow,
  yellowDark,
} from '@radix-ui/colors'

/**
 * @description 预设配色方案值域，数组顺序即设置项展示顺序。
 */
export const THEME_SCHEME_IDS = [
  'gray-blue',
  'sand-amber',
  'slate-indigo',
  'sage-grass',
] as const

/**
 * @description 预设配色方案 id。
 */
export type ThemeSchemeId = (typeof THEME_SCHEME_IDS)[number]

/**
 * @description 缺省配色方案。
 */
export const DEFAULT_THEME_SCHEME: ThemeSchemeId = 'slate-indigo'

/**
 * @description 已解析的明暗模式。
 */
export type ThemeMode = 'light' | 'dark'

/**
 * @description 自定义方案预览色。
 */
export interface ThemeSchemeCore {
  /** 窗口底。 */
  bg: string
  /** 面板底。 */
  panel: string
  /** 主文字。 */
  text: string
  /** 强调色。 */
  accent: string
}

/**
 * @description Radix 中性色阶 id。
 */
export const RADIX_NEUTRAL_IDS = [
  'gray',
  'mauve',
  'slate',
  'sage',
  'olive',
  'sand',
] as const

/**
 * @description Radix 中性色阶 id。
 */
export type RadixNeutralId = (typeof RADIX_NEUTRAL_IDS)[number]

/**
 * @description Radix 强调色阶 id，数组顺序即自定义弹窗下拉顺序。
 */
export const RADIX_ACCENT_IDS = [
  'tomato',
  'red',
  'ruby',
  'crimson',
  'pink',
  'plum',
  'purple',
  'violet',
  'iris',
  'indigo',
  'blue',
  'cyan',
  'teal',
  'jade',
  'green',
  'grass',
  'bronze',
  'gold',
  'brown',
  'orange',
  'amber',
  'yellow',
  'lime',
  'mint',
  'sky',
] as const

/**
 * @description Radix 强调色阶 id。
 */
export type RadixAccentId = (typeof RADIX_ACCENT_IDS)[number]

/**
 * @description 全部 Radix 色阶 id。
 */
export type RadixPaletteId = RadixNeutralId | RadixAccentId

/**
 * @description Radix 方案配对；primaryText 按色阶自动定（亮色阶用深字）。
 */
export interface RadixSchemePair {
  /** 中性色阶 id。 */
  neutral: RadixNeutralId
  /** 强调色阶 id。 */
  accent: RadixAccentId
  /** 主按钮文字色。 */
  primaryText: string
}

/**
 * @description 预设方案定义。
 */
export interface ThemeScheme {
  /** 方案 id。 */
  id: ThemeSchemeId
  /** 设置项展示名。 */
  name: string
  /** Radix 色阶配对。 */
  radix: RadixSchemePair
  /** 浅色展示色。 */
  light: ThemeSchemeCore
  /** 深色展示色。 */
  dark: ThemeSchemeCore
}

/**
 * @description 自定义方案（设置表 themeSchemeCustom 的条目）。
 */
export interface CustomThemeScheme {
  /** 方案 id（nanoid / UUID，仅本地唯一）。 */
  id: string
  /** 用户命名。 */
  name: string
  /** 中性色阶。 */
  neutral: RadixNeutralId
  /** 强调色阶。 */
  accent: RadixAccentId
}

/**
 * @description 自定义方案引用前缀。
 */
export const CUSTOM_SCHEME_PREFIX = 'custom:'

/**
 * @description 自定义方案引用（写入设置 themeScheme 的值）。
 */
export type CustomSchemeRef = `custom:${string}`

/**
 * @description 设置项 scheme 值：预设 id 或自定义引用。
 */
export type ThemeSchemeRef = ThemeSchemeId | CustomSchemeRef

/**
 * @description 方案令牌集，键与 CSS 变量一一对应。
 */
export interface ThemeSchemeTokens {
  /** 窗口底。 */
  win: string
  /** 面板底。 */
  panel: string
  /** 面板软色。 */
  panelSoft: string
  /** chip 底。 */
  chipbg: string
  /** 悬停底。 */
  hover: string
  /** 按下底。 */
  active: string
  /** 选中底。 */
  selected: string
  /** 强调色软底。 */
  soft: string
  /** 主文字。 */
  text: string
  /** 次文字。 */
  muted: string
  /** 弱文字。 */
  faint: string
  /** 面板边框。 */
  panelBorder: string
  /** 发丝线。 */
  hairline: string
  /** chip 边框。 */
  chipborder: string
  /** 强调色。 */
  accent: string
  /** 主按钮底。 */
  primary: string
  /** 主按钮文字。 */
  primaryText: string
  /** 阅读态强调色。 */
  read: string
  /** 强调色边线。 */
  accentLine: string
  /** 滚动条。 */
  scrollbar: string
  /** 滚动条悬停。 */
  scrollbarHover: string
  /** 图谱选中文字。 */
  graphActiveFg: string
  /** 图谱点。 */
  graphPoint: string
  /** 图谱点高亮。 */
  graphPointHi: string
  /** 图谱点变暗。 */
  graphPointDim: string
  /** 图谱外部点。 */
  graphPointOut: string
  /** 图谱边。 */
  graphEdge: string
  /** 图谱边高亮。 */
  graphEdgeHi: string
  /** 图谱连线高亮。 */
  graphLineHi: string
}

/**
 * @description Radix 色阶包（浅/深两套，键前缀为色阶名）。
 */
interface RadixPalette {
  /** 色阶名（键前缀）。 */
  key: RadixPaletteId
  /** 浅色阶。 */
  light: Record<string, string>
  /** 深色阶。 */
  dark: Record<string, string>
}

/**
 * @description 全部可用的 Radix 色阶。
 */
const RADIX_PALETTES: Record<RadixPaletteId, RadixPalette> = {
  gray: { key: 'gray', light: gray, dark: grayDark },
  mauve: { key: 'mauve', light: mauve, dark: mauveDark },
  slate: { key: 'slate', light: slate, dark: slateDark },
  sage: { key: 'sage', light: sage, dark: sageDark },
  olive: { key: 'olive', light: olive, dark: oliveDark },
  sand: { key: 'sand', light: sand, dark: sandDark },
  tomato: { key: 'tomato', light: tomato, dark: tomatoDark },
  red: { key: 'red', light: red, dark: redDark },
  ruby: { key: 'ruby', light: ruby, dark: rubyDark },
  crimson: { key: 'crimson', light: crimson, dark: crimsonDark },
  pink: { key: 'pink', light: pink, dark: pinkDark },
  plum: { key: 'plum', light: plum, dark: plumDark },
  purple: { key: 'purple', light: purple, dark: purpleDark },
  violet: { key: 'violet', light: violet, dark: violetDark },
  iris: { key: 'iris', light: iris, dark: irisDark },
  indigo: { key: 'indigo', light: indigo, dark: indigoDark },
  blue: { key: 'blue', light: blue, dark: blueDark },
  cyan: { key: 'cyan', light: cyan, dark: cyanDark },
  teal: { key: 'teal', light: teal, dark: tealDark },
  jade: { key: 'jade', light: jade, dark: jadeDark },
  green: { key: 'green', light: green, dark: greenDark },
  grass: { key: 'grass', light: grass, dark: grassDark },
  bronze: { key: 'bronze', light: bronze, dark: bronzeDark },
  gold: { key: 'gold', light: gold, dark: goldDark },
  brown: { key: 'brown', light: brown, dark: brownDark },
  orange: { key: 'orange', light: orange, dark: orangeDark },
  amber: { key: 'amber', light: amber, dark: amberDark },
  yellow: { key: 'yellow', light: yellow, dark: yellowDark },
  lime: { key: 'lime', light: lime, dark: limeDark },
  mint: { key: 'mint', light: mint, dark: mintDark },
  sky: { key: 'sky', light: sky, dark: skyDark },
}

/**
 * @description 主按钮需配深色文字的亮色阶（Radix 官方约定）。
 */
const DARK_TEXT_ACCENTS: ReadonlySet<RadixAccentId> = new Set([
  'sky',
  'mint',
  'lime',
  'yellow',
  'amber',
])

/**
 * @description 预设方案清单：四套 Radix 配对，缺省为 Slate · Indigo。
 */
export const THEME_SCHEMES: readonly ThemeScheme[] = [
  {
    id: 'gray-blue',
    name: 'Gray · Blue',
    radix: { neutral: 'gray', accent: 'blue', primaryText: '#ffffff' },
    light: radixSchemeCore('gray', 'blue', 'light'),
    dark: radixSchemeCore('gray', 'blue', 'dark'),
  },
  {
    id: 'sand-amber',
    name: 'Sand · Amber',
    radix: { neutral: 'sand', accent: 'amber', primaryText: '#1c1c1c' },
    light: radixSchemeCore('sand', 'amber', 'light'),
    dark: radixSchemeCore('sand', 'amber', 'dark'),
  },
  {
    id: 'slate-indigo',
    name: 'Slate · Indigo',
    radix: { neutral: 'slate', accent: 'indigo', primaryText: '#ffffff' },
    light: radixSchemeCore('slate', 'indigo', 'light'),
    dark: radixSchemeCore('slate', 'indigo', 'dark'),
  },
  {
    id: 'sage-grass',
    name: 'Sage · Grass',
    radix: { neutral: 'sage', accent: 'grass', primaryText: '#ffffff' },
    light: radixSchemeCore('sage', 'grass', 'light'),
    dark: radixSchemeCore('sage', 'grass', 'dark'),
  },
]

/**
 * @description 令牌键到 CSS 变量名的映射。
 */
const CSS_VAR_BY_TOKEN: Record<keyof ThemeSchemeTokens, string> = {
  win: '--color-win',
  panel: '--color-panel',
  panelSoft: '--color-panel-soft',
  chipbg: '--color-chipbg',
  hover: '--color-hover',
  active: '--color-active',
  selected: '--color-selected',
  soft: '--color-blue-soft',
  text: '--color-text',
  muted: '--color-muted',
  faint: '--color-faint',
  panelBorder: '--color-panel-border',
  hairline: '--color-hairline',
  chipborder: '--color-chipborder',
  accent: '--color-accent',
  primary: '--color-primary',
  primaryText: '--color-primary-text',
  read: '--color-read',
  accentLine: '--color-accent-line',
  scrollbar: '--color-scrollbar',
  scrollbarHover: '--color-scrollbar-hover',
  graphActiveFg: '--color-graph-active-fg',
  graphPoint: '--color-graph-point',
  graphPointHi: '--color-graph-point-hi',
  graphPointDim: '--color-graph-point-dim',
  graphPointOut: '--color-graph-point-out',
  graphEdge: '--color-graph-edge',
  graphEdgeHi: '--color-graph-edge-hi',
  graphLineHi: '--color-graph-line-hi',
}

/**
 * @description 全部方案 CSS 变量名；切回缺省方案时按此清单清除内联变量。
 */
export const THEME_SCHEME_CSS_VARS: readonly string[] = Object.values(CSS_VAR_BY_TOKEN)

/**
 * @description 自定义方案 id 允许的字符集合（nanoid / UUID）。
 */
const CUSTOM_ID_PATTERN = /^[\w-]{1,64}$/

/**
 * @description 自定义方案名称最大长度。
 */
const CUSTOM_NAME_MAX = 40

/**
 * @description 取色阶指定档位的色值。
 * @param id 色阶 id。
 * @param mode 明暗模式。
 * @param step 档位（1–12）。
 * @returns 十六进制颜色。
 * @remarks 色阶由依赖包提供，缺档说明依赖版本与映射表不匹配。
 */
function radixStep(id: RadixPaletteId, mode: ThemeMode, step: number): string {
  const palette = RADIX_PALETTES[id]
  const value = (mode === 'light'
    ? palette.light
    : palette.dark)[`${palette.key}${step}`]
  if (!value)
    throw new Error(`Radix 色阶缺失：${palette.key}${step}`)
  return value
}

/**
 * @description 十六进制颜色转 RGB 通道。
 * @param hex 六位十六进制颜色。
 * @returns 三个 0–255 通道值。
 */
function hexToRgb(hex: string): [number, number, number] {
  const raw = hex.replace('#', '')
  return [
    Number.parseInt(raw.slice(0, 2), 16),
    Number.parseInt(raw.slice(2, 4), 16),
    Number.parseInt(raw.slice(4, 6), 16),
  ]
}

/**
 * @description RGB 通道转六位十六进制颜色。
 * @param rgb 三个通道值。
 * @returns 小写十六进制颜色。
 */
function rgbToHex(rgb: [number, number, number]): string {
  const hex = rgb.map((value) => {
    const clamped = Math.min(255, Math.max(0, Math.round(value)))
    return clamped.toString(16).padStart(2, '0')
  })
  return `#${hex.join('')}`
}

/**
 * @description 两个颜色按比例线性混合。
 * @param from 起始颜色。
 * @param to 目标颜色。
 * @param t 混合比例（0 = 起始色，1 = 目标色）。
 * @returns 混合后的十六进制颜色。
 */
function mix(from: string, to: string, t: number): string {
  const a = hexToRgb(from)
  const b = hexToRgb(to)
  return rgbToHex([
    a[0] + (b[0] - a[0]) * t,
    a[1] + (b[1] - a[1]) * t,
    a[2] + (b[2] - a[2]) * t,
  ])
}

/**
 * @description 按强调色阶决定主按钮文字色：亮色阶用深字，其余白字。
 * @param accent 强调色阶 id。
 * @returns 主按钮文字色。
 */
export function radixPrimaryText(accent: RadixAccentId): string {
  return DARK_TEXT_ACCENTS.has(accent)
    ? '#1c1c1c'
    : '#ffffff'
}

/**
 * @description Radix 配对在指定模式下的展示色（窗口底、面板、文字、强调）。
 * @param neutral 中性色阶 id。
 * @param accent 强调色阶 id。
 * @param mode 明暗模式。
 * @returns 方案展示色。
 */
export function radixSchemeCore(
  neutral: RadixNeutralId,
  accent: RadixAccentId,
  mode: ThemeMode,
): ThemeSchemeCore {
  return {
    bg: radixStep(neutral, mode, mode === 'light'
      ? 3
      : 1),
    panel: radixStep(neutral, mode, mode === 'light'
      ? 1
      : 3),
    text: radixStep(neutral, mode, 12),
    accent: radixStep(accent, mode, 9),
  }
}

/**
 * @description 按 id 取预设方案定义。
 * @param id 预设方案 id。
 * @returns 对应方案；查找失败退回首个方案。
 */
function schemeOf(id: ThemeSchemeId): ThemeScheme {
  return THEME_SCHEMES.find(scheme => scheme.id === id) ?? THEME_SCHEMES[0]
}

/**
 * @description 是否自定义方案引用。
 * @param value 待判定值。
 * @returns 合法自定义引用时为 true。
 */
export function isCustomSchemeRef(value: unknown): value is CustomSchemeRef {
  return (
    typeof value === 'string'
    && value.startsWith(CUSTOM_SCHEME_PREFIX)
    && CUSTOM_ID_PATTERN.test(value.slice(CUSTOM_SCHEME_PREFIX.length))
  )
}

/**
 * @description 设置值归一：预设 id 或合法自定义引用，其余回落缺省方案。
 * @param value 设置中的原始值。
 * @returns 合法方案引用。
 */
export function normalizeThemeSchemeRef(value: unknown): ThemeSchemeRef {
  if (isCustomSchemeRef(value))
    return value
  return typeof value === 'string'
    && (THEME_SCHEME_IDS as readonly string[]).includes(value)
    ? (value as ThemeSchemeId)
    : DEFAULT_THEME_SCHEME
}

/**
 * @description 生成自定义方案引用。
 * @param id 自定义方案 id。
 * @returns 带前缀的引用。
 */
export function customSchemeRef(id: string): CustomSchemeRef {
  return `${CUSTOM_SCHEME_PREFIX}${id}`
}

/**
 * @description 取自定义方案引用中的 id。
 * @param ref 自定义方案引用。
 * @returns 方案 id。
 */
function customIdOf(ref: CustomSchemeRef): string {
  return ref.slice(CUSTOM_SCHEME_PREFIX.length)
}

/**
 * @description 读侧校验自定义方案数组：丢弃非法条目、去重 id、裁剪名称。
 * @param value 设置中的原始值。
 * @returns 合法自定义方案列表。
 */
export function normalizeCustomSchemes(value: unknown): CustomThemeScheme[] {
  if (!Array.isArray(value))
    return []
  const seen = new Set<string>()
  const result: CustomThemeScheme[] = []
  for (const item of value) {
    if (!item || typeof item !== 'object')
      continue
    const raw = item as Record<string, unknown>
    const id = typeof raw.id === 'string'
      ? raw.id
      : ''
    if (!CUSTOM_ID_PATTERN.test(id) || seen.has(id))
      continue
    const neutral
      = typeof raw.neutral === 'string'
        && (RADIX_NEUTRAL_IDS as readonly string[]).includes(raw.neutral)
        ? (raw.neutral as RadixNeutralId)
        : null
    const accent
      = typeof raw.accent === 'string'
        && (RADIX_ACCENT_IDS as readonly string[]).includes(raw.accent)
        ? (raw.accent as RadixAccentId)
        : null
    if (!neutral || !accent)
      continue
    const trimmed = typeof raw.name === 'string'
      ? raw.name.trim().slice(0, CUSTOM_NAME_MAX)
      : ''
    seen.add(id)
    result.push({
      id,
      name: trimmed || '自定义',
      neutral,
      accent,
    })
  }
  return result
}

/**
 * @description 自定义方案转 Radix 配对。
 * @param scheme 自定义方案。
 * @returns 配对（primaryText 按强调色阶计算）。
 */
export function customSchemePair(scheme: CustomThemeScheme): RadixSchemePair {
  return {
    neutral: scheme.neutral,
    accent: scheme.accent,
    primaryText: radixPrimaryText(scheme.accent),
  }
}

/**
 * @description 解析方案引用对应的 Radix 配对。
 * @param ref 方案引用。
 * @param customs 自定义方案列表。
 * @returns 配对；自定义引用失效时为 null。
 */
export function schemePairOf(
  ref: ThemeSchemeRef,
  customs: readonly CustomThemeScheme[],
): RadixSchemePair | null {
  if (isCustomSchemeRef(ref)) {
    const id = customIdOf(ref)
    const found = customs.find(scheme => scheme.id === id)
    return found
      ? customSchemePair(found)
      : null
  }
  return schemeOf(ref).radix
}

/**
 * @description 校验事件载荷中的 Radix 配对（跨进程入口的边界校验）。
 * @param value 待校验值。
 * @returns 合法配对；字段非法时为 null。
 */
export function normalizeSchemePair(value: unknown): RadixSchemePair | null {
  if (!value || typeof value !== 'object')
    return null
  const raw = value as Record<string, unknown>
  const neutral
    = typeof raw.neutral === 'string'
      && (RADIX_NEUTRAL_IDS as readonly string[]).includes(raw.neutral)
      ? (raw.neutral as RadixNeutralId)
      : null
  const accent
    = typeof raw.accent === 'string'
      && (RADIX_ACCENT_IDS as readonly string[]).includes(raw.accent)
      ? (raw.accent as RadixAccentId)
      : null
  if (!neutral || !accent)
    return null
  return {
    neutral,
    accent,
    primaryText: radixPrimaryText(accent),
  }
}

/**
 * @description 方案引用对应的展示色（设置项色块与自定义弹窗预览）。
 * @param ref 方案引用。
 * @param customs 自定义方案列表。
 * @returns 浅/深展示色；自定义引用失效时回落缺省方案。
 */
export function schemeCoresOf(
  ref: ThemeSchemeRef,
  customs: readonly CustomThemeScheme[],
): { light: ThemeSchemeCore, dark: ThemeSchemeCore } {
  if (isCustomSchemeRef(ref)) {
    const pair = schemePairOf(ref, customs)
    if (pair) {
      return {
        light: radixSchemeCore(pair.neutral, pair.accent, 'light'),
        dark: radixSchemeCore(pair.neutral, pair.accent, 'dark'),
      }
    }
    return schemeCoresOf(DEFAULT_THEME_SCHEME, customs)
  }
  const preset = schemeOf(ref)
  return { light: preset.light, dark: preset.dark }
}

/**
 * @description 计算 Radix 配对在指定模式下的完整令牌集。
 * @param pair Radix 色阶配对。
 * @param mode 已解析的明暗模式。
 * @returns 方案令牌集。
 * @remarks 表面三档：浅色 panel1/soft2/win3，深色 win1/soft2/panel3；文字 11/12 为 Radix 文本档。
 */
function pairTokens(pair: RadixSchemePair, mode: ThemeMode): ThemeSchemeTokens {
  const light = mode === 'light'
  const win = radixStep(pair.neutral, mode, light ? 3 : 1)
  const muted = radixStep(pair.neutral, mode, 11)
  return {
    win,
    panel: radixStep(pair.neutral, mode, light ? 1 : 3),
    panelSoft: radixStep(pair.neutral, mode, light ? 3 : 2),
    chipbg: radixStep(pair.neutral, mode, light ? 3 : 4),
    hover: radixStep(pair.neutral, mode, 4),
    active: radixStep(pair.neutral, mode, 5),
    selected: radixStep(pair.neutral, mode, 5),
    soft: radixStep(pair.accent, mode, 3),
    text: radixStep(pair.neutral, mode, 12),
    muted,
    faint: mix(muted, win, 0.45),
    panelBorder: radixStep(pair.neutral, mode, 6),
    hairline: radixStep(pair.neutral, mode, 6),
    chipborder: radixStep(pair.neutral, mode, 7),
    accent: radixStep(pair.accent, mode, 9),
    primary: radixStep(pair.accent, mode, 9),
    primaryText: pair.primaryText,
    read: radixStep(pair.accent, mode, 9),
    accentLine: radixStep(pair.accent, mode, 7),
    scrollbar: radixStep(pair.neutral, mode, 7),
    scrollbarHover: radixStep(pair.neutral, mode, 8),
    graphActiveFg: radixStep(pair.accent, mode, 11),
    graphPoint: radixStep(pair.accent, mode, 8),
    graphPointHi: radixStep(pair.accent, mode, 9),
    graphPointDim: radixStep(pair.neutral, mode, light ? 7 : 5),
    graphPointOut: radixStep(pair.neutral, mode, light ? 6 : 4),
    graphEdge: radixStep(pair.neutral, mode, light ? 5 : 4),
    graphEdgeHi: radixStep(pair.neutral, mode, 7),
    graphLineHi: radixStep(pair.accent, mode, 8),
  }
}

/**
 * @description 配对令牌转 CSS 变量表。
 * @param pair Radix 色阶配对。
 * @param mode 已解析的明暗模式。
 * @returns CSS 变量名到色值的映射。
 */
function pairCssVars(pair: RadixSchemePair, mode: ThemeMode): Record<string, string> {
  const tokens = pairTokens(pair, mode)
  const vars: Record<string, string> = {}
  for (const key of Object.keys(CSS_VAR_BY_TOKEN) as Array<keyof ThemeSchemeTokens>) {
    vars[CSS_VAR_BY_TOKEN[key]] = tokens[key]
  }
  return vars
}

/**
 * @description 预设方案令牌转 CSS 变量表。
 * @param id 预设方案 id。
 * @param mode 已解析的明暗模式。
 * @returns CSS 变量名到色值的映射。
 */
export function themeSchemeCssVars(
  id: ThemeSchemeId,
  mode: ThemeMode,
): Record<string, string> {
  return pairCssVars(schemeOf(id).radix, mode)
}

/**
 * @description 任意方案引用的 CSS 变量表。
 * @param ref 方案引用。
 * @param pair 自定义方案配对（仅自定义引用使用）。
 * @param mode 已解析的明暗模式。
 * @returns CSS 变量名到色值的映射；自定义配对缺失时为空表。
 */
export function schemeCssVars(
  ref: ThemeSchemeRef,
  pair: RadixSchemePair | null,
  mode: ThemeMode,
): Record<string, string> {
  if (isCustomSchemeRef(ref)) {
    return pair
      ? pairCssVars(pair, mode)
      : {}
  }
  return themeSchemeCssVars(ref, mode)
}

/**
 * @description 预设方案在指定模式下的窗口底色（原生窗口铺底用）。
 * @param id 预设方案 id。
 * @param mode 已解析的明暗模式。
 * @returns 十六进制窗口底色。
 */
export function themeSchemeWindowColor(id: ThemeSchemeId, mode: ThemeMode): string {
  return pairTokens(schemeOf(id).radix, mode).win
}

/**
 * @description 配对在指定模式下的窗口底色。
 * @param pair Radix 色阶配对。
 * @param mode 已解析的明暗模式。
 * @returns 十六进制窗口底色。
 */
export function pairWindowColor(pair: RadixSchemePair, mode: ThemeMode): string {
  return pairTokens(pair, mode).win
}
