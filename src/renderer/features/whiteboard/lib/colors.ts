import { WHITEBOARD_COLORS } from './constants'

/**
 * @description 把白板调色板编号或十六进制色值转换为可用的 CSS 颜色。
 */
export function colorValue(color?: string): string | undefined {
  if (!color)
    return undefined
  const paletteColor = WHITEBOARD_COLORS.find(item => item.id === color)
  if (paletteColor)
    return paletteColor.value
  return /^#[\da-f]{3,8}$/i.test(color)
    ? color
    : undefined
}
