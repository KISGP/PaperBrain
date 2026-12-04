// 本地检索条目展示格式化。

/**
 * @description 论文作者字段 → 摘要行文本（字符串按分号/逗号拆分；超 3 人截断加「等」）。
 * @param authors 作者字段（数组或分隔符串）。
 * @returns 格式化文本；空值返回空串。
 */
export function authorsSummary(authors: unknown): string {
  const list = Array.isArray(authors)
    ? authors.filter((v): v is string => typeof v === 'string')
    : typeof authors === 'string'
      ? authors.split(/[;,]/u).map(value => value.trim()).filter(Boolean)
      : []
  if (!list.length)
    return ''
  return list.slice(0, 3).join(', ') + (list.length > 3
    ? ' 等'
    : '')
}
