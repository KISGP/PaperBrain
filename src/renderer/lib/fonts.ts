/**
 * @description 界面字体应用与双窗同步。预置字体：Google Fonts css2 分片直链（三层源回退），拉取
 * unicode-range CSS 注入 <style>，浏览器只下载用到字形的分片、Chromium 磁盘缓存复用；
 * 自定义字体经 fonts_read 字节注册（同 id 一次）。--font-pb 运行时覆盖 = 所选 + 系统栈兜底，
 * --font-pb-mono 与 KaTeX 不动。
 */

import { emit, listen } from '@renderer/lib/ipc'
import { logger } from '@renderer/lib/logger'

type SettingsLike = Record<string, unknown> | undefined | null

const SYSTEM_STACK
  = '-apple-system, BlinkMacSystemFont, "Segoe UI", "Microsoft YaHei", "PingFang SC", "Hiragino Sans GB", system-ui, sans-serif'

/**
 * @description 默认根字号（px）；界面字号一律 rem，改动此处按比例缩放全部界面文字。
 */
export const DEFAULT_UI_FONT_SIZE = 16

/**
 * @description 界面字号档位（根字号 px）：标准 16 = 现有观感；设置页与引导页共用。
 */
export const UI_FONT_SIZES = [
  { label: '小', value: 14 },
  { label: '标准', value: 16 },
  { label: '大', value: 18 },
  { label: '特大', value: 20 },
] as const

/**
 * @description 字号设置值归一：取整、限 10–24，非法值回落默认。
 */
export function normalizeUiFontSize(value: unknown): number {
  const n = Math.round(Number(value))
  return Number.isFinite(n) && n >= 10 && n <= 24
    ? n
    : DEFAULT_UI_FONT_SIZE
}

/**
 * @description 应用根字号（rem 基准）；写入 html 内联样式，组件无需感知。
 */
export function applyUiFontSize(value: unknown): void {
  document.documentElement.style.fontSize = `${normalizeUiFontSize(value)}px`
}

/* ---------- 预置字体（Google Fonts 分片直链） ---------- */

export interface PresetFont { id: string, name: string, css: string }

/**
 * @description 预置字体清单（常量；css2 API 可变字重一份覆盖全部权重，css = Google 声明的真实族名）。
 */
export const PRESET_FONTS: PresetFont[] = [
  { id: 'NotoSerifSC', name: 'Noto Serif SC', css: 'Noto Serif SC' },
]

// 字体源回退链：官方国内 → 国内第三方 → 官方国际；分片 URL 跟随 CSS 所在源。
const PRESET_CSS_SOURCES = [
  'https://fonts.googleapis.cn',
  'https://fonts.font.im',
  'https://fonts.googleapis.com',
] as const

let presetCssInjected = false

/**
 * @description 拉取预置字体 unicode-range 分片 CSS 并注入 <style>（幂等；三源依次回退，
 * 全失败记日志静默降级为系统栈）。
 */
async function ensurePresetFontCss(): Promise<void> {
  if (presetCssInjected)
    return
  const path = '/css2?family=Noto+Serif+SC:wght@200..900&display=swap'
  for (const base of PRESET_CSS_SOURCES) {
    try {
      const res = await fetch(`${base}${path}`)
      if (!res.ok)
        throw new Error(`HTTP ${res.status}`)
      const css = await res.text()
      if (!css.includes('@font-face'))
        throw new Error('响应非字体 CSS')
      const style = document.createElement('style')
      style.id = 'pb-preset-fonts'
      style.textContent = css
      document.head.append(style)
      presetCssInjected = true
      return
    }
    catch (e) {
      const detail = e instanceof Error
        ? e.message
        : String(e)
      logger().warn(`[fonts] 字体源不可用: ${base} (${detail})`)
    }
  }
  logger().warn('[fonts] 预置字体三源均不可用，回落系统栈')
}

/* ---------- 在线字体（Google Fonts 按家族添加，settings.onlineFonts 持久化） ---------- */

const onlineInjected = new Set<string>()

/**
 * @description 校验并注入指定家族的 css2 分片 CSS（幂等；可变轴梯子逐试后回退无轴请求，
 * 三源依次回退）。@returns ok=可用；missing=家族不存在或形态不符；network=三源均不可达。
 */
export async function ensureOnlineFontCss(family: string): Promise<'ok' | 'missing' | 'network'> {
  const name = family.trim()
  if (!name || onlineInjected.has(name))
    return 'ok'
  const q = encodeURIComponent(name).replaceAll('%20', '+')
  const paths = [
    ...[
      '100..900',
      '200..900',
      '300..900',
      '400..700',
    ]
      .map(axis => `/css2?family=${q}:wght@${axis}&display=swap`),
    // 无轴请求兜底：仅静态权重的家族
    `/css2?family=${q}&display=swap`,
  ]
  let sawResponse = false
  for (const base of PRESET_CSS_SOURCES) {
    for (const path of paths) {
      try {
        const res = await fetch(`${base}${path}`)
        sawResponse = true
        if (!res.ok)
          continue
        const css = await res.text()
        if (!css.includes('@font-face'))
          continue
        const style = document.createElement('style')
        style.dataset.onlineFamily = name
        style.textContent = css
        document.head.append(style)
        onlineInjected.add(name)
        return 'ok'
      }
      catch {
        /* 本源不可达，换下一源/下一路径 */
      }
    }
  }
  return sawResponse ? 'missing' : 'network'
}

/**
 * @description 移除指定家族已注入的 CSS（删除在线字体时调用；其余窗待重启自然失效）。
 */
export function removeOnlineFontCss(family: string): void {
  const name = family.trim()
  onlineInjected.delete(name)
  for (const el of document.querySelectorAll('style[data-online-family]')) {
    if ((el as HTMLElement).dataset.onlineFamily === name)
      el.remove()
  }
}

/* ---------- 自定义字体（fonts_read 字节注册） ---------- */

/**
 * @description 自定义字体注册缓存：id → FontFace 家族名。
 */
const registered = new Map<string, string>()

/**
 * @description 注册自定义字体（id = 文件主名；同 id 只注册一次），返回 CSS 家族名；失败返回 null。
 */
export async function registerCustomFont(id: string): Promise<string | null> {
  const hit = registered.get(id)
  if (hit)
    return hit
  try {
    const buf = await window.api.fonts_read(id)
    const family = `pb-custom-${id}`
    const face = new FontFace(family, buf)
    await face.load()
    document.fonts.add(face)
    registered.set(id, family)
    return family
  }
  catch {
    return null
  }
}

/**
 * @description 按 uiFont 设置组装并覆盖 --font-pb（预置/自定义不可用时静默回落系统栈）。
 */
async function applyUiFont(value: string | undefined | null): Promise<void> {
  const v = value ?? ''
  let chosen: string | null = null
  try {
    if (v.startsWith('preset:')) {
      const id = v.slice('preset:'.length)
      const preset = PRESET_FONTS.find(f => f.id === id)
      if (preset) {
        // 双窗启动时序：applyUiFont 可能先于启动注入，此处按需幂等补拉
        await ensurePresetFontCss()
        chosen = preset.css
      }
    }
    else if (v.startsWith('online:')) {
      const family = v.slice('online:'.length)
      // 启动时序同预置：按需幂等补拉；不可用则静默回落系统栈
      if (await ensureOnlineFontCss(family) === 'ok')
        chosen = family.trim()
    }
    else if (v) {
      chosen = await registerCustomFont(v)
    }
  }
  catch {
    chosen = null
  }
  const root = document.documentElement
  if (chosen) {
    root.style.setProperty('--font-pb', `${chosen}, ${SYSTEM_STACK}`)
  }
  else {
    // 回落系统栈：移除内联覆盖，让 @theme 定义的默认值生效
    root.style.removeProperty('--font-pb')
  }
}

async function readUiSettings(): Promise<{ uiFont: string, uiFontSize: number }> {
  try {
    const settings = (await window.api.getConfig()) as SettingsLike
    return {
      uiFont: (settings?.uiFont as string) || '',
      uiFontSize: normalizeUiFontSize(settings?.uiFontSize),
    }
  }
  catch {
    return { uiFont: '', uiFontSize: DEFAULT_UI_FONT_SIZE }
  }
}

/**
 * @description 各窗启动初始化：读设置应用字体与根字号 + 监听跨窗同步事件（main/reader/tabs/agent 聊天窗入口各调一次）。
 */
export async function initUiTypography(): Promise<void> {
  await ensurePresetFontCss()
  const { uiFont, uiFontSize } = await readUiSettings()
  await applyUiFont(uiFont)
  applyUiFontSize(uiFontSize)
  try {
    listen('ui-font-changed', (e) => {
      void applyUiFont(e.payload?.value)
    })
    listen('ui-font-size-changed', (e) => {
      applyUiFontSize(e.payload?.value)
    })
  }
  catch {
    /* 事件桥不可用则忽略 */
  }
}

/**
 * @description 设置保存后调用：本窗立即应用 + 广播跨窗同步事件。
 */
export async function broadcastUiFont(value: string | undefined | null): Promise<void> {
  await applyUiFont(value)
  try {
    emit('ui-font-changed', { value: value ?? '' })
  }
  catch {
    /* 事件桥不可用则忽略 */
  }
}

/**
 * @description 字号设置保存后调用：本窗立即应用根字号 + 广播跨窗同步事件。
 */
export function broadcastUiFontSize(value: unknown): void {
  applyUiFontSize(value)
  try {
    emit('ui-font-size-changed', {
      value: normalizeUiFontSize(value),
    })
  }
  catch {
    /* 事件桥不可用则忽略 */
  }
}
