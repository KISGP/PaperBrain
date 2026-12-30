/**
 * @description 主题（浅色/深色/跟随系统）与配色方案主进程侧：窗口原生底色随两者同步。
 * 设置读取经注入的回调（deps 在 initBackend 装配后才可用），system 档按系统偏好解析。
 */

import { type Json } from '@main/infra/db/client'
import { isUiStyle, UI_STYLE, type UiStyle } from '@shared/lib/settingsMeta'
import { type CustomThemeScheme, DEFAULT_THEME_SCHEME, isCustomSchemeRef, normalizeCustomSchemes, normalizeSchemePair, normalizeThemeSchemeRef, pairWindowColor, type RadixSchemePair, schemePairOf, type ThemeSchemeRef, themeSchemeWindowColor } from '@shared/lib/themeSchemes'
import { BrowserWindow, nativeTheme } from 'electron'

/**
 * @description 设置读取回调签名：返回当前设置 JSON（未装配时 undefined）。
 */
type ReadSettings = () => Json | undefined

let readSettings: ReadSettings | null = null

/**
 * @description 注入设置读取回调（initBackend 装配后调用一次）。
 */
export function initThemeProvider(reader: ReadSettings): void {
  readSettings = reader
}

/**
 * @description 读取窗口首帧使用的设备主题，引导阶段使用经典布局。
 */
export function resolvedUiStyle(): UiStyle {
  const style = readSettings?.()?.uiStyle
  return isUiStyle(style)
    ? style
    : UI_STYLE.def
}

/**
 * @description 解析当前主题：手动设置值直取，system/非法值按系统偏好。
 */
export function resolvedTheme(): 'light' | 'dark' {
  const setting = readSettings?.()?.theme
  if (setting === 'light' || setting === 'dark')
    return setting
  return nativeTheme.shouldUseDarkColors ? 'dark' : 'light'
}

/**
 * @description 解析当前配色方案引用：预设 id 或自定义引用，非法值回落缺省方案。
 * @returns 合法方案引用。
 */
export function resolvedThemeScheme(): ThemeSchemeRef {
  return normalizeThemeSchemeRef(readSettings?.()?.themeScheme)
}

/**
 * @description 读当前自定义方案列表（读侧校验，丢弃非法条目）。
 * @returns 合法自定义方案列表。
 */
export function resolvedCustomSchemes(): CustomThemeScheme[] {
  return normalizeCustomSchemes(readSettings?.()?.themeSchemeCustom)
}

/**
 * @description 解析当前方案对应的 Radix 配对。
 * @returns 配对；自定义引用失效时为 null。
 */
export function resolvedSchemePair(): RadixSchemePair | null {
  return schemePairOf(resolvedThemeScheme(), resolvedCustomSchemes())
}

/**
 * @description 主题与方案对应窗口底色：建窗与切换时铺底，遮住渲染层首帧前的空档。
 * @param override 事件载荷携带的方案引用与配对（跨窗同步时优先于库读，避免写入与广播的时序竞争）。
 * @returns 十六进制窗口底色。
 */
export function themeBackgroundColor(override?: {
  scheme?: unknown
  pair?: unknown
}): string {
  const mode = resolvedTheme()
  const ref = normalizeThemeSchemeRef(override?.scheme ?? readSettings?.()?.themeScheme)
  if (isCustomSchemeRef(ref)) {
    const pair = normalizeSchemePair(override?.pair) ?? schemePairOf(ref, resolvedCustomSchemes())
    return pair
      ? pairWindowColor(pair, mode)
      : themeSchemeWindowColor(DEFAULT_THEME_SCHEME, mode)
  }
  return themeSchemeWindowColor(ref, mode)
}

/** 透明窗登记表：底色同步跳过这些窗口，不透明色会击穿 transparent: true */
const transparentWins = new WeakSet<BrowserWindow>()

/**
 * @description 登记透明窗口（创建时调用一次）：此后主题底色同步对其豁免。
 * @param win 透明 BrowserWindow。
 */
export function markTransparentWindow(win: BrowserWindow): void {
  transparentWins.add(win)
}

/**
 * @description 全部窗口（含隐藏阅读壳）底色随主题与方案同步，避免缩放边缘露旧色；透明窗豁免。
 * @param override 事件载荷携带的方案引用与配对，优先于库读。
 */
export function syncWindowBackgrounds(override?: {
  scheme?: unknown
  pair?: unknown
}): void {
  const hex = themeBackgroundColor(override)
  for (const w of BrowserWindow.getAllWindows()) {
    if (w.isDestroyed() || transparentWins.has(w))
      continue
    w.setBackgroundColor(hex)
  }
}
