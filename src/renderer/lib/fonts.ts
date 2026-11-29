// 界面字体应用与双窗同步。预置字体：vite 插件扫描 public/fonts 生成 manifest.json
// （<Family>[-_]<Weight>.ttf），启动按清单 FontFace url 源注册、未使用不下载；自定义字体经
// fonts_read 字节注册（同 id 一次）。--font-pb 运行时覆盖 = 所选 + 系统栈兜底（--font-pb-mono 与 KaTeX 不动）。

import { emit, listen } from '@/lib/ipc'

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

/* ---------- 预置字体（manifest 驱动） ---------- */

export interface PresetFontFile { file: string, weight: string }
export interface PresetFont { id: string, name: string, css: string, files: PresetFontFile[] }

let presetManifest: PresetFont[] | null = null

/**
 * @description 预置字体清单（vite 插件生成的 fonts/manifest.json；失败返回空 = 仅系统栈可用）。
 */
export async function loadPresetFonts(): Promise<PresetFont[]> {
  if (presetManifest)
    return presetManifest
  try {
    const res = await fetch('fonts/manifest.json')
    const data = (await res.json()) as { fonts?: unknown } | null
    presetManifest = Array.isArray(data?.fonts)
      ? (data.fonts as PresetFont[])
      : []
  }
  catch {
    presetManifest = []
  }
  return presetManifest
}

const presetAdded = new Set<string>()

/**
 * @description 注册全部预置字体（FontFace url 源——注册零成本，实际下载由 CSS 使用触发；幂等）。
 */
export async function registerPresetFonts(): Promise<void> {
  const list = await loadPresetFonts()
  for (const f of list) {
    for (const file of f.files) {
      const key = `${f.css}@${file.weight}`
      if (presetAdded.has(key))
        continue
      try {
        document.fonts.add(
          new FontFace(f.css, `url(fonts/${file.file})`, {
            weight: file.weight,
            display: 'swap',
          }),
        )
        presetAdded.add(key)
      }
      catch {
        /* 单条失败忽略 */
      }
    }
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
      // 双窗启动时序：applyUiFont 可能先于启动注册，此处按需幂等注册
      await registerPresetFonts()
      const list = await loadPresetFonts()
      if (list.some(f => f.id === id))
        chosen = `pb-preset-${id}`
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
  await registerPresetFonts()
  const { uiFont, uiFontSize } = await readUiSettings()
  await applyUiFont(uiFont)
  applyUiFontSize(uiFontSize)
  try {
    listen<{ value: string }>('ui-font-changed', (e) => {
      void applyUiFont(e.payload?.value)
    })
    listen<{ value: unknown }>('ui-font-size-changed', (e) => {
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
