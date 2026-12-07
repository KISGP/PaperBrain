/**
 * @description 命中摘录的高亮区间计算（渲染前纯函数）。
 * 计算摘录中全部命中词的字符区间（大小写不敏感，重叠区间合并）。
 * @param excerpt 摘录原文。
 * @param terms 命中词列表（空词忽略）。
 * @returns 升序不重叠的 [起, 止) 区间。
 */

export function highlightRanges(excerpt: string, terms: string[]): Array<[number, number]> {
  const lower = excerpt.toLowerCase()
  const needles = [
    ...new Set(terms.map(term => term.trim().toLowerCase()).filter(Boolean)),
  ]
  if (!needles.length)
    return []
  const ranges: Array<[number, number]> = []
  for (const needle of needles) {
    let at = lower.indexOf(needle)
    while (at !== -1) {
      ranges.push([at, at + needle.length])
      at = lower.indexOf(needle, at + needle.length)
    }
  }
  ranges.sort((a, b) => a[0] - b[0] || a[1] - b[1])
  const marks: Array<[number, number]> = []
  for (const range of ranges) {
    const last = marks[marks.length - 1]
    if (last && range[0] <= last[1])
      last[1] = Math.max(last[1], range[1])
    else marks.push([range[0], range[1]])
  }
  return marks
}
