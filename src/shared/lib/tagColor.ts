/**
 * @description 标签颜色唯一来源：标签本身带色，无「无色」状态。有效色三优先级 = 自身显式色（tags.color，
 * 仅 set_tag_color 写入）> 最近祖先显式色（单父树向下继承）> 按 id 派生色（cyrb53 哈希映射
 * 色相 0–360°、固定饱和度/明度；不落库纯现算，改名/移动不变色）。派生与继承计算全仓只此一处，
 * 禁在消费方面再散抄。胶囊淡彩底的混色比例与文字基色是主题相关 CSS 变量（--tag-tint /
 * --tag-fg-base / --tag-fg-self，themes/shared/tokens.css 深浅两套定义），本模块只产出 color-mix 模板。
 */

import { type Tag } from '@shared/types'

const HEX_RE = /^#[0-9a-f]{6}$/i

// 派生色固定饱和度/明度（%）：只让色相随 id 变化，观感可控
const DERIVED_S = 62
const DERIVED_L = 46

/**
 * @description tags.color 是否为合法显式色。库内值按不可信输入处理，非法值一律按未设色降级。
 */
export function isHexColor(v: string | null | undefined): v is string {
  return typeof v === 'string' && HEX_RE.test(v)
}

/**
 * @description HSL 转 HEX（h ∈ [0,360)，s/l 为百分数）。
 */
function hslToHex(h: number, s: number, l: number): string {
  const sn = s / 100
  const ln = l / 100
  const k = (n: number): number => (n + h / 30) % 12
  const a = sn * Math.min(ln, 1 - ln)
  const f = (n: number): number => ln - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)))
  const hex = [
    f(0),
    f(8),
    f(4),
  ]
    .map(v => Math.round(v * 255).toString(16).padStart(2, '0'))
    .join('')
  return `#${hex}`
}

/**
 * @description cyrb53 字符串哈希：分布均匀，零依赖。
 */
function cyrb53(str: string): number {
  let h1 = 0xDEADBEEF
  let h2 = 0x41C6CE57
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i)
    h1 = Math.imul(h1 ^ ch, 2654435761)
    h2 = Math.imul(h2 ^ ch, 1597334677)
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909)
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909)
  return 4294967296 * (2097151 & h2) + (h1 >>> 0)
}

const derivedCache = new Map<string, string>()

/**
 * @description 标签 id → 派生展示色（HEX）。同 id 恒同色（模块级记忆化）；id 不随改名/移动变化。
 */
export function derivedTagColor(id: string): string {
  const cached = derivedCache.get(id)
  if (cached)
    return cached
  const hex = hslToHex(cyrb53(id) % 360, DERIVED_S, DERIVED_L)
  derivedCache.set(id, hex)
  return hex
}

/**
 * @description 标签有效色：自身显式色 > 最近祖先显式色 > 自身派生色。
 * @param tag 目标标签行。
 * @param index 标签索引（buildTagIndex 产物；父链上溯用）。
 * @returns HEX 色串。
 * @remarks 父链成环或悬挂时按已访问集合截断，回落自身派生色，不会死循环。
 */
export function effectiveTagColor(tag: Tag, index: Map<string, Tag>): string {
  let cur: Tag | undefined = tag
  const seen = new Set<string>()
  while (cur && !seen.has(cur.id)) {
    seen.add(cur.id)
    if (isHexColor(cur.color))
      return cur.color
    cur = cur.parentId
      ? index.get(cur.parentId)
      : undefined
  }
  return derivedTagColor(tag.id)
}

/**
 * @description 管理对话框色板：18 格色相采样（每 20°，饱和度/明度与派生色一致）。
 */
export const TAG_COLOR_SWATCHES: readonly string[] = Array.from(
  { length: 18 },
  (_, i) => hslToHex(i * 20, DERIVED_S, DERIVED_L),
)

/**
 * @description 胶囊淡彩底样式：底色=标签色混面板色、文字=标签色混主题文字基色，比例随深浅主题
 * 由 CSS 变量切换；返回值直接透传 style。
 */
export function tagChipFace(hex: string): { background: string, color: string } {
  return {
    background: `color-mix(in oklab, var(--color-panel), ${hex} var(--tag-tint))`,
    color: `color-mix(in oklab, ${hex} var(--tag-fg-self), var(--tag-fg-base))`,
  }
}
