/**
 * @description PDF 页面主题（九档：原色/深色/七底色）：只作用于 PDF 位图的上屏呈现层，渲染 Worker 与
 * 位图缓存零改动，切换即时生效。底色档=衬底色 + 位图 mix-blend-mode:multiply；深色档=invert+hue-rotate 反转。
 * 与窗口主题（theme.ts）完全独立。跨窗同步：设置保存 → emit → main 路由默认分支转播全部窗口与阅读标签。
 */

import type { CSSProperties } from 'react'
import { emit, listen } from '@renderer/lib/ipc'
import { logger } from '@renderer/lib/logger'
import { saveSetting } from '@renderer/lib/settings'
import { useSyncExternalStore } from 'react'

/**
 * @description PDF 主题档位值（settings.pdfTheme 的存储值）。
 */
export type PdfThemeValue
  = | 'none'
    | 'dark'
    | 'green'
    | 'cream'
    | 'brown'
    | 'grass'
    | 'blue'
    | 'violet'
    | 'pink'

/**
 * @description PDF 主题档位定义。
 */
export interface PdfThemeItem {
  /** 档位值 */
  value: PdfThemeValue
  /** 界面显示名 */
  label: string
  /** 呈现类型：none=原样；tint=底色 multiply；dark=反转 */
  kind: 'none' | 'tint' | 'dark'
  /** 档位色样与页面衬底色（tint 档=multiply 衬底；dark 档仅作下拉色样） */
  color?: string
  /** 页面间留白（滚动区）背景：底色档取底色向白浅化的变体（四周比页面浅） */
  gap?: string
}

/**
 * @description 深色档位图滤镜。
 */
const PDF_DARK_FILTER = 'invert(1) hue-rotate(180deg)'

/**
 * @description 深色档页面衬底色（位图未就绪的首次铺底也取此色，避免白闪）。
 */
const PDF_DARK_SURFACE = '#161616'

/**
 * @description 九档清单（单一事实源：工具栏下拉与样式应用同源）。
 *  底色档色值 = 流行护眼色板原型向白混 40% 的定稿值；留白 = 底色再向白混 45%（四周比页面浅）。
 */
export const PDF_THEMES: PdfThemeItem[] = [
  {
    value: 'none',
    label: '原色',
    kind: 'none',
    gap: '#ececea',
  },
  {
    value: 'dark',
    label: '深色',
    kind: 'dark',
    color: PDF_DARK_SURFACE,
    gap: '#171717',
  },
  {
    value: 'green',
    label: '豆沙绿',
    kind: 'tint',
    color: '#ddf4e0',
    gap: '#ecf9ed',
  },
  {
    value: 'cream',
    label: '杏仁黄',
    kind: 'tint',
    color: '#fcfcea',
    gap: '#fdfdf1',
  },
  {
    value: 'brown',
    label: '秋叶褐',
    kind: 'tint',
    color: '#fff6ec',
    gap: '#fff9f2',
  },
  {
    value: 'grass',
    label: '青草绿',
    kind: 'tint',
    color: '#eef4de',
    gap: '#f3f8e7',
  },
  {
    value: 'blue',
    label: '海天蓝',
    kind: 'tint',
    color: '#e8ecf6',
    gap: '#f0f3fa',
  },
  {
    value: 'violet',
    label: '葛巾紫',
    kind: 'tint',
    color: '#f2f3fe',
    gap: '#f6f7fe',
  },
  {
    value: 'pink',
    label: '胭脂红',
    kind: 'tint',
    color: '#feefeb',
    gap: '#fff4f0',
  },
]

/**
 * @description PDF 主题默认档（原色）。
 */
export const DEFAULT_PDF_THEME: PdfThemeValue = 'none'

/** 当前已应用档位（模块级单源；usePdfTheme/setPdfTheme 读写同一份） */
let currentTheme: PdfThemeValue = DEFAULT_PDF_THEME

/**
 * @description 档位订阅者（usePdfTheme 注册，notify 时触发重渲染）。
 */
const listeners = new Set<() => void>()

function subscribePdfTheme(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

function getPdfThemeSnapshot(): PdfThemeValue {
  return currentTheme
}

/**
 * @description 通知全部订阅者。
 */
function notify(): void {
  for (const l of listeners) l()
}

/**
 * @description 设置值归一：非法值回落原色。
 */
export function normalizePdfTheme(value: unknown): PdfThemeValue {
  return PDF_THEMES.some(t => t.value === value)
    ? (value as PdfThemeValue)
    : DEFAULT_PDF_THEME
}

/**
 * @description 档位定义查询（值域受 normalize 保证，必命中）。
 */
function pdfThemeItem(value: PdfThemeValue): PdfThemeItem {
  return PDF_THEMES.find(t => t.value === value) ?? PDF_THEMES[0]
}

/**
 * @description PDF 位图（页面/缩略图/引用气泡 <img>）的上屏呈现样式（原色档返回空对象）。
 */
export function pdfBitmapStyle(value: PdfThemeValue): CSSProperties {
  const kind = pdfThemeItem(value).kind
  if (kind === 'tint')
    return { mixBlendMode: 'multiply' }
  if (kind === 'dark')
    return { filter: PDF_DARK_FILTER }
  return {}
}

/**
 * @description PDF 页面衬底色（位图容器的背景，multiply 的作用底；深色档兼作首绘防白闪底色）。
 */
export function pdfSurfaceColor(value: PdfThemeValue): string {
  const item = pdfThemeItem(value)
  if (item.kind === 'tint')
    return item.color ?? '#ffffff'
  if (item.kind === 'dark')
    return PDF_DARK_SURFACE
  return '#ffffff'
}

/**
 * @description PDF 页面间留白（滚动区）背景色（原色档保持现有浅灰）。
 */
export function pdfGapColor(value: PdfThemeValue): string {
  return pdfThemeItem(value).gap ?? '#ececea'
}

/**
 * @description React 侧档位订阅：本地切换与跨窗同步都触发重渲染。
 */
export function usePdfTheme(): PdfThemeValue {
  return useSyncExternalStore(
    subscribePdfTheme,
    getPdfThemeSnapshot,
    () => DEFAULT_PDF_THEME,
  )
}

/**
 * @description 切换档位：本地立即生效 + patch 落盘（主进程合并写）+ 广播跨窗同步事件。
 */
export async function setPdfTheme(value: PdfThemeValue): Promise<void> {
  currentTheme = value
  notify()
  try {
    await saveSetting({ pdfTheme: value })
    emit('pdf-theme-changed', { value })
  }
  catch (err) {
    // 持久化/广播失败只影响下次启动与其他窗口，本会话档位保持
    logger().warn(
      '[pdfTheme] 保存失败:',
      err instanceof Error
        ? err.stack
        : String(err),
    )
  }
}

/**
 * @description 各窗启动初始化：读设置应用档位 + 监听跨窗同步事件（reader 与 agent 聊天窗入口各调一次）。
 */
export async function initPdfTheme(): Promise<void> {
  try {
    const settings = (await window.api.getConfig()) as Record<string, unknown>
    currentTheme = normalizePdfTheme(settings.pdfTheme)
  }
  catch {
    currentTheme = DEFAULT_PDF_THEME
  }
  notify()
  try {
    listen('pdf-theme-changed', (e) => {
      const value = normalizePdfTheme(e.payload?.value)
      // 发端窗应用在先、主进程回播同一事件在后：同值跳过（避免重复通知）
      if (value === currentTheme)
        return
      currentTheme = value
      notify()
    })
  }
  catch {
    /* 事件桥不可用则忽略 */
  }
}
