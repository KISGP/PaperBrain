/**
 * @description Zotero 自由文本日期的解析结果（缺项为 null）。
 */

export interface ZoteroDateParts {
  year: number | null
  month: number | null
  day: number | null
}

/**
 * @description 解析 Zotero 日期字段为年/月/日：四位年起始（允许前置杂文），分隔符兼容
 *   `-` `/` `.`（"2020-05"、"2020/5/1"、"2020.05.01" 均可）；月限 1–12，日限 1–31 且
 *   仅在月存在时生效，0 或越界视为缺项。
 * @param value 原始日期串（"2020" / "2020-05" / "2020-05-01"，可带尾随原文）。
 * @returns 年 / 月 / 日；无四位年时各项为 null。
 */
export function parseZoteroDate(value: string): ZoteroDateParts {
  const match = value.match(/(?:^|\D)(\d{4})(?:[-/.](\d{1,2}))?(?:[-/.](\d{1,2}))?/)
  if (!match)
    return { year: null, month: null, day: null }
  const year = Number(match[1])
  const month = match[2]
    ? Number(match[2])
    : null
  const day = match[3]
    ? Number(match[3])
    : null
  return {
    year: year > 0
      ? year
      : null,
    month: month !== null && month >= 1 && month <= 12
      ? month
      : null,
    day: day !== null && month !== null && day >= 1 && day <= 31
      ? day
      : null,
  }
}
