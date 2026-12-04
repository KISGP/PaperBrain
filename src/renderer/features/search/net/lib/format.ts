// 检索条目展示格式化（列表行与预览抽屉共用）。

/**
 * @description 作者数组 → 摘要行文本（超 3 人截断加「等」）。
 * @param authors 作者名列表（缺省按空处理）。
 * @returns 格式化文本；空清单返回空串。
 */
export function authorsText(authors: readonly string[] | null | undefined): string {
  const list = Array.isArray(authors)
    ? authors
    : []
  if (!list.length)
    return ''
  return list.slice(0, 3).join(', ') + (list.length > 3
    ? ' 等'
    : '')
}
