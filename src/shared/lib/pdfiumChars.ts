// pdfium 字形→Unicode 映射失败回吐字符的判定唯一事实源：C0/C1 控制、软连字符、
// U+FFFD、私用区显示无字形（方框），粘贴时不可见字符还会被下游剥除。
// 消费方：extract worker 行级归一化与 paperText 全文归一化。

/**
 * @description 判断码点是否为 pdfium 映射失败的破损字符。
 * @param cp Unicode 码点。
 * @returns 破损字符时 true。
 */
export function isBrokenCodepoint(cp: number): boolean {
  return (
    cp <= 0x08
    || (cp >= 0x0E && cp <= 0x1F)
    || (cp >= 0x7F && cp <= 0x9F)
    || cp === 0xAD
    || cp === 0xFFFD
    || (cp >= 0xE000 && cp <= 0xF8FF)
  )
}
