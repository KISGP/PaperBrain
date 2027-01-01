/**
 * @description 界面主题（浅色/深色/跟随系统）与配色方案：html[data-theme] 属性驱动双令牌表，方案以
 * html 内联变量覆盖同名令牌。
 * 解析链路单一：设置三态值 → system 档经 prefers-color-scheme 解析出 light/dark →
 * 写 data-theme（媒体查询只作系统档监听源）。跨窗同步：设置保存 → emit → main 转播全部窗口与阅读标签。
 */

import { emit, listen } from '@renderer/lib/ipc'
import { logger } from '@renderer/lib/logger'
import { isUiMotionReduced } from '@renderer/lib/motion'
import { type ThemeSweepFrame } from '@shared/events'
import { isUiStyle, normalizeThemeTransition, UI_STYLE, type UiStyle } from '@shared/lib/settingsMeta'
import { DEFAULT_THEME_SCHEME, isCustomSchemeRef, normalizeCustomSchemes, normalizeSchemePair, normalizeThemeSchemeRef, type RadixSchemePair, schemeCssVars, schemePairOf, THEME_SCHEME_CSS_VARS, type ThemeSchemeRef } from '@shared/lib/themeSchemes'
import { type ThemeSetting, type ThemeTransitionSetting } from '@shared/types'
import { useSyncExternalStore } from 'react'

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

const themeListeners = new Set<() => void>()
/** 最近一次应用的主题设置值，用于判断是否跟随系统切换。 */
let currentSetting: ThemeSetting = DEFAULT_THEME
let currentTransition: ThemeTransitionSetting = 'off'
const transitionListeners = new Set<() => void>()
let activeLiquidGlassTransition: {
  transition: ViewTransition
  sweep: HTMLDivElement
  resolved: 'light' | 'dark'
} | null = null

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
 * @description 当前明暗主题切换效果。
 */
export function useThemeTransition(): ThemeTransitionSetting {
  return useSyncExternalStore(
    subscribeThemeTransition,
    () => currentTransition,
    () => 'off',
  )
}

function subscribeThemeTransition(notify: () => void): () => void {
  transitionListeners.add(notify)
  return () => transitionListeners.delete(notify)
}

function applyThemeTransition(setting: ThemeTransitionSetting): void {
  if (setting === currentTransition)
    return
  currentTransition = setting
  if (setting === 'off')
    cancelLiquidGlassTransition(true)
  transitionListeners.forEach(notify => notify())
}

function cancelLiquidGlassTransition(commitPending: boolean): void {
  const active = activeLiquidGlassTransition
  if (!active)
    return
  activeLiquidGlassTransition = null
  active.transition.skipTransition()
  active.sweep.remove()
  delete document.documentElement.dataset.themeTransition
  if (commitPending && resolvedTheme() !== active.resolved)
    applyResolvedTheme(active.resolved)
}

function runLiquidGlassTransition(resolved: 'light' | 'dark', frame?: ThemeSweepFrame): void {
  cancelLiquidGlassTransition(false)
  if (resolved === resolvedTheme())
    return

  const root = document.documentElement
  root.dataset.themeTransition = 'liquid-glass'
  const sweep = document.createElement('div')
  sweep.className = 'theme-transition-sweep'
  sweep.setAttribute('aria-hidden', 'true')
  const transition = document.startViewTransition(() => {
    if (activeLiquidGlassTransition?.sweep !== sweep)
      return
    applyResolvedTheme(resolved)
    document.body.append(sweep)
  })
  const active = { transition, sweep, resolved }
  activeLiquidGlassTransition = active

  void transition.ready.then(() => {
    if (activeLiquidGlassTransition !== active)
      return
    // 将整窗 DIP 映射到当前视图的 CSS 像素，分屏两侧沿用同一个椭圆中心。
    const sx = window.innerWidth / (frame?.bounds.width || window.innerWidth || 1)
    const sy = window.innerHeight / (frame?.bounds.height || window.innerHeight || 1)
    const width = (frame?.width ?? window.innerWidth) * sx
    const height = (frame?.height ?? window.innerHeight) * sy
    const x = (frame?.bounds.x ?? 0) * sx
    const y = (frame?.bounds.y ?? 0) * sy
    const position = (offset: number) => `${-x}px ${offset * height - y}px`
    const maskSize = `${width}px ${height * 3}px`
    const timing = { duration: 1500, easing: 'cubic-bezier(0.33, 0, 0.35, 1)', fill: 'both' } as const
    const mask = root.animate({
      maskPosition: [
        position(-2),
        position(0),
      ],
      maskSize: [maskSize, maskSize],
    }, {
      ...timing,
      pseudoElement: '::view-transition-old(root)',
    })
    const band = root.animate({
      width: [`${width}px`, `${width}px`],
      height: [`${height}px`, `${height}px`],
      translate: [
        position(-1),
        position(1),
      ],
    }, {
      ...timing,
      pseudoElement: '::view-transition-group(theme-band)',
    })
    if (frame) {
      const start = frame.startAt - performance.timeOrigin
      mask.startTime = start
      band.startTime = start
    }
  }).catch(() => transition.skipTransition())

  const finish = () => {
    if (activeLiquidGlassTransition !== active)
      return
    activeLiquidGlassTransition = null
    sweep.remove()
    delete root.dataset.themeTransition
    if (resolvedTheme() !== resolved)
      applyResolvedTheme(resolved)
  }
  void transition.finished.then(finish, finish)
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
  // 初始化和跨窗过渡都可能晚于组件挂载，写入后再通知订阅者读取实际主题。
  themeListeners.forEach(notify => notify())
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
function applyThemeSetting(setting: ThemeSetting, animated = false, frame?: ThemeSweepFrame): void {
  currentSetting = setting
  const resolved = setting === 'system'
    ? systemResolved()
    : setting
  if (animated && canAnimateTheme() && !document.hidden && typeof document.startViewTransition === 'function') {
    if (currentTransition === 'liquid-glass') {
      runLiquidGlassTransition(resolved, frame)
      return
    }
    cancelLiquidGlassTransition(true)
    /* 被抢占/跳过的过渡其 ready 等 reject，未接会进 unhandledrejection 兜底日志，显式吞掉 */
    const vt = document.startViewTransition(() => {
      applyResolvedTheme(resolved)
    })
    vt.ready.catch(() => {})
    vt.updateCallbackDone.catch(() => {})
    vt.finished.catch(() => {})
    return
  }
  cancelLiquidGlassTransition(true)
  applyResolvedTheme(resolved)
}

/**
 * @description 读设置应用主题与配色方案；设置不可读时抛出。
 * @remarks 引导期（后端未装配）调用会失败，由调用方决定回落行为。
 */
async function applyThemeFromSettings(): Promise<void> {
  const revision = styleRevision
  const settings = (await window.api.getConfig()) as Record<string, unknown>
  applyThemeTransition(normalizeThemeTransition(settings.themeTransition))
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
      // 普通切换已在发端窗本地应用，光带切换统一从回播启动。
      if (setting === currentSetting)
        return
      applyThemeSetting(setting, e.payload?.animated === true, e.payload?.frame)
    })
    listen('theme-transition-changed', (e) => {
      applyThemeTransition(normalizeThemeTransition(e.payload?.setting))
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
      if (currentSetting === 'system') {
        cancelLiquidGlassTransition(false)
        applyResolvedTheme(systemResolved())
      }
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
  const shouldAnimate = animated || currentTransition === 'liquid-glass'
  if (currentTransition !== 'liquid-glass')
    applyThemeSetting(setting, shouldAnimate)
  try {
    emit('theme-changed', { setting, animated: shouldAnimate })
  }
  catch {
    if (currentTransition === 'liquid-glass')
      applyThemeSetting(setting, shouldAnimate)
  }
  return Promise.resolve()
}

/**
 * @description 设置保存后更新本窗的明暗切换效果并同步其他窗口。
 * @param setting 新的明暗切换效果。
 */
export function broadcastUiThemeTransition(setting: ThemeTransitionSetting): void {
  applyThemeTransition(setting)
  try {
    emit('theme-transition-changed', { setting })
  }
  catch (error) {
    logger().error('[theme-transition] 广播失败', String(error))
  }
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
  themeListeners.add(onChange)
  return () => themeListeners.delete(onChange)
}
