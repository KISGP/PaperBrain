/**
 * @description 界面主题（浅色/深色/跟随系统）与配色方案：html[data-theme] 属性驱动双令牌表，方案以
 * html 内联变量覆盖同名令牌。
 * 解析链路单一：设置三态值 → system 档经 prefers-color-scheme 解析出 light/dark →
 * 写 data-theme（媒体查询只作系统档监听源）。跨窗同步：设置保存 → emit → main 转播全部窗口与阅读标签。
 */

import { emit, listen } from '@renderer/lib/ipc'
import { logger } from '@renderer/lib/logger'
import { isUiMotionReduced } from '@renderer/lib/motion'
import { isUiStyle, UI_STYLE, type UiStyle } from '@shared/lib/settingsMeta'
import { DEFAULT_THEME_SCHEME, isCustomSchemeRef, normalizeCustomSchemes, normalizeSchemePair, normalizeThemeSchemeRef, type RadixSchemePair, schemeCssVars, schemePairOf, THEME_SCHEME_CSS_VARS, type ThemeSchemeRef } from '@shared/lib/themeSchemes'
import { type ThemeSetting } from '@shared/types'
import { useEffect, useState, useSyncExternalStore } from 'react'

/**
 * @description 主题设置默认值。
 */
export const DEFAULT_THEME: ThemeSetting = 'system'

/**
 * @description 主题档位选项：浅色 / 深色 / 跟随系统（设置页与引导页共用）。
 */
export const THEME_OPTIONS = [
  { label: '浅色', value: 'light' },
  { label: '深色', value: 'dark' },
  { label: '跟随系统', value: 'system' },
] as const satisfies ReadonlyArray<{ label: string, value: ThemeSetting }>

const bootStyle = document.documentElement.dataset.uiStyle
let currentStyle: UiStyle = isUiStyle(bootStyle)
  ? bootStyle
  : UI_STYLE.def
// 预加载无法取得配置时，也必须在挂载前选中明确的主题作用域。
document.documentElement.dataset.uiStyle = currentStyle
let styleRevision = 0
const styleListeners = new Set<() => void>()

function applyUiStyle(style: UiStyle) {
  document.documentElement.dataset.uiStyle = style
  if (style === currentStyle)
    return
  currentStyle = style
  styleListeners.forEach(notify => notify())
}

function subscribeStyle(notify: () => void) {
  styleListeners.add(notify)
  return () => styleListeners.delete(notify)
}

/**
 * @description 订阅本机应用主题，布局和首帧样式使用相同的值。
 */
export function useUiStyle(): UiStyle {
  return useSyncExternalStore(subscribeStyle, () => currentStyle)
}

/**
 * @description 保存成功后更新当前窗口并通知同设备的其他窗口。
 */
export function broadcastUiStyle(style: UiStyle): void {
  styleRevision += 1
  applyUiStyle(style)
  emit('ui-style-changed', { style })
}

const DARK_QUERY = '(prefers-color-scheme: dark)'

/** 最近一次应用的主题设置值（useResolvedTheme 判断系统切换是否需要跟随） */
let currentSetting: ThemeSetting = DEFAULT_THEME

/** 当前配色方案引用与自定义配对（本窗唯一状态；系统切换与跨窗同步重写同一份令牌） */
let currentScheme: ThemeSchemeRef = DEFAULT_THEME_SCHEME
let currentPair: RadixSchemePair | null = null

/**
 * @description 方案状态键：引用 + 配对，用于事件去重与 React 订阅。
 */
function schemeKey(ref: ThemeSchemeRef, pair: RadixSchemePair | null): string {
  return pair
    ? `${ref}|${pair.neutral}:${pair.accent}`
    : ref
}

/**
 * @description 设置值归一：非法值回落「跟随系统」。
 */
export function normalizeTheme(value: unknown): ThemeSetting {
  return value === 'light' || value === 'dark' || value === 'system'
    ? value
    : DEFAULT_THEME
}

/**
 * @description 当前文档能否跑主题过渡动画：未开启减少动效。
 */
function canAnimateTheme(): boolean {
  return !isUiMotionReduced()
}

/**
 * @description 当前已解析主题（initUiTheme 尚未跑完时按浅色计）。
 */
export function resolvedTheme(): 'light' | 'dark' {
  return document.documentElement.dataset.theme === 'dark'
    ? 'dark'
    : 'light'
}

// 方案令牌写在 html 内联变量上，覆盖生成基线；模式切换时按新表重写。
// 失效自定义引用不写覆盖（回落 index.css 生成基线），切回时清除内联变量。
function applySchemeVars(mode: 'light' | 'dark'): void {
  const style = document.documentElement.style
  const vars = schemeCssVars(currentScheme, currentPair, mode)
  if (!Object.keys(vars).length) {
    for (const name of THEME_SCHEME_CSS_VARS) style.removeProperty(name)
    return
  }
  for (const [name, value] of Object.entries(vars)) style.setProperty(name, value)
}

/**
 * @description 应用已解析主题：写 html data-theme，全部令牌变量随属性切换；随后按当前方案重写方案令牌。
 */
export function applyResolvedTheme(resolved: 'light' | 'dark'): void {
  document.documentElement.dataset.theme = resolved
  applySchemeVars(resolved)
}

/**
 * @description 系统当前深浅偏好。
 */
function systemResolved(): 'light' | 'dark' {
  return window.matchMedia(DARK_QUERY).matches
    ? 'dark'
    : 'light'
}

/**
 * @description 按设置值解析并应用主题（system 档实时读系统偏好）；animated 且可动画时整页交叉淡变，否则即时切换。
 */
function applyThemeSetting(setting: ThemeSetting, animated = false): void {
  currentSetting = setting
  const resolved = setting === 'system'
    ? systemResolved()
    : setting
  if (animated && canAnimateTheme()) {
    /* 被抢占/跳过的过渡其 ready 等 reject，未接会进 unhandledrejection 兜底日志，显式吞掉 */
    const vt = document.startViewTransition(() => {
      applyResolvedTheme(resolved)
    })
    vt.ready.catch(() => {})
    vt.updateCallbackDone.catch(() => {})
    vt.finished.catch(() => {})
    return
  }
  applyResolvedTheme(resolved)
}

/**
 * @description 读设置应用主题与配色方案；设置不可读时抛出。
 * @remarks 引导期（后端未装配）调用会失败，由调用方决定回落行为。
 */
async function applyThemeFromSettings(): Promise<void> {
  const revision = styleRevision
  const settings = (await window.api.getConfig()) as Record<string, unknown>
  if (revision === styleRevision) {
    applyUiStyle(isUiStyle(settings.uiStyle)
      ? settings.uiStyle
      : UI_STYLE.def)
  }
  const ref = normalizeThemeSchemeRef(settings.themeScheme)
  const customs = normalizeCustomSchemes(settings.themeSchemeCustom)
  const pair = isCustomSchemeRef(ref)
    ? schemePairOf(ref, customs)
    : null
  currentScheme = isCustomSchemeRef(ref) && !pair
    ? DEFAULT_THEME_SCHEME
    : ref
  currentPair = isCustomSchemeRef(currentScheme)
    ? pair
    : null
  applyThemeSetting(normalizeTheme(settings.theme))
}

/**
 * @description 各窗启动初始化：读设置应用主题与配色方案 + 监听跨窗同步事件与系统深浅切换（各入口各调一次）。
 */
export async function initUiTheme(): Promise<void> {
  // 先订阅再读取，防止刚打开的标签用过期配置覆盖切换事件。
  try {
    listen('ui-style-changed', ({ payload }) => {
      if (!isUiStyle(payload?.style)) {
        logger().error('[ui-style-changed] 应用主题无效。')
        return
      }
      styleRevision += 1
      applyUiStyle(payload.style)
    })
  }
  catch (error) {
    logger().error('[ui-style-changed] 监听失败', String(error))
  }
  try {
    await applyThemeFromSettings()
  }
  catch {
    currentScheme = DEFAULT_THEME_SCHEME
    currentPair = null
    applyThemeSetting(DEFAULT_THEME)
  }
  try {
    listen('theme-changed', (e) => {
      const setting = normalizeTheme(e.payload?.setting)
      /* 发端窗应用在先、主进程回播同一事件在后：同值跳过二次应用，
         否则重复起过渡会抢占前一个并触发其 ready reject */
      if (setting === currentSetting)
        return
      applyThemeSetting(setting, e.payload?.animated === true)
    })
    listen('theme-scheme-changed', (e) => {
      const ref = normalizeThemeSchemeRef(e.payload?.scheme)
      const pair = normalizeSchemePair(e.payload?.pair)
      const resolvedPair = isCustomSchemeRef(ref)
        ? pair
        : null
      const nextScheme = isCustomSchemeRef(ref) && !resolvedPair
        ? DEFAULT_THEME_SCHEME
        : ref
      const nextPair = isCustomSchemeRef(nextScheme)
        ? resolvedPair
        : null
      if (schemeKey(nextScheme, nextPair) === schemeKey(currentScheme, currentPair))
        return
      currentScheme = nextScheme
      currentPair = nextPair
      applySchemeVars(resolvedTheme())
    })
    // 系统自动切换即时生效，无动画（仅手动切换才有过渡）
    window.matchMedia(DARK_QUERY).addEventListener('change', () => {
      if (currentSetting === 'system')
        applyResolvedTheme(systemResolved())
    })
  }
  catch {
    /* 事件桥不可用则忽略 */
  }
}

/**
 * @description 后端就绪后重读设置并应用主题与配色方案：引导切壳等 getConfig 曾失败的窗口用；事件监听已在 initUiTheme 挂好，此处不重复挂。
 * @remarks 设置不可读时保留当前主题不动作。
 */
export async function refreshUiThemeFromSettings(): Promise<void> {
  try {
    await applyThemeFromSettings()
  }
  catch {
    /* 设置不可读时保留当前主题 */
  }
}

/**
 * @description 设置保存后调用：本窗应用 + 广播跨窗同步事件。animated=false 时跳过整页 View Transition。
 * 交叉淡变（顶栏图标自带形变动画，整页淡变会把它盖住），动画标记随载荷传递到各窗。
 */
export function broadcastUiTheme(setting: ThemeSetting, animated = true): Promise<void> {
  applyThemeSetting(setting, animated)
  try {
    emit('theme-changed', { setting, animated })
  }
  catch {
    /* 事件桥不可用则忽略 */
  }
  return Promise.resolve()
}

/**
 * @description 设置保存后调用：本窗应用配色方案 + 广播跨窗同步事件。
 * @param scheme 目标方案引用。
 * @param pair 自定义方案配对（自定义引用必传；预设传 null）。
 */
export function broadcastUiThemeScheme(
  scheme: ThemeSchemeRef,
  pair: RadixSchemePair | null = null,
): Promise<void> {
  const resolvedPair = isCustomSchemeRef(scheme)
    ? pair
    : null
  currentScheme = isCustomSchemeRef(scheme) && !resolvedPair
    ? DEFAULT_THEME_SCHEME
    : scheme
  currentPair = isCustomSchemeRef(currentScheme)
    ? resolvedPair
    : null
  applySchemeVars(resolvedTheme())
  try {
    emit('theme-scheme-changed', { scheme: currentScheme, pair: currentPair })
  }
  catch {
    /* 事件桥不可用则忽略 */
  }
  return Promise.resolve()
}

/**
 * @description 系统深浅偏好订阅：system 档下解析实际深浅用（直接读系统查询，不经 data-theme 回读，
 * 避免过渡回调帧与回播事件的时序竞争）；仅订阅系统切换，不随跨窗同步触发。
 */
export function useSystemPrefersDark(): boolean {
  const [dark, setDark] = useState(() => window.matchMedia(DARK_QUERY).matches)
  useEffect(() => {
    const mq = window.matchMedia(DARK_QUERY)
    const onChange = () => setDark(mq.matches)
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  }, [])
  return dark
}

/**
 * @description 解析实际生效深浅：显式档直用，system 档跟系统偏好。不经 data-theme 回读，过渡回调帧与回播事件存在时序竞争。
 * @param setting 主题设置档。
 * @returns 实际生效深浅。
 */
export function useEffectiveTheme(setting: ThemeSetting): 'light' | 'dark' {
  const systemDark = useSystemPrefersDark()
  return setting === 'system'
    ? (systemDark ? 'dark' : 'light')
    : setting
}

/**
 * @description React 侧已解析主题订阅：跨窗同步与系统切换都会触发重渲染（canvas 场景重绘用）。
 */
export function useResolvedTheme(): 'light' | 'dark' {
  return useSyncExternalStore(
    subscribeResolvedTheme,
    resolvedTheme,
    () => 'light',
  )
}

function subscribeResolvedTheme(onChange: () => void): () => void {
  const unlisten = listen('theme-changed', onChange)
  const mq = window.matchMedia(DARK_QUERY)
  const onSystem = () => {
    if (currentSetting === 'system')
      onChange()
  }
  mq.addEventListener('change', onSystem)
  return () => {
    unlisten()
    mq.removeEventListener('change', onSystem)
  }
}
