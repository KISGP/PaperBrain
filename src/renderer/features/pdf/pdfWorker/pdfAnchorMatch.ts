/**
 * @description 批注锚点匹配的纯文本/几何工具（无 pdf.js 依赖，便于单测）。
 * 词间距阈值（×字号）：同行相邻 text item 水平间距超过该比例才补空格。
 */

export const SPACE_GAP_RATIO = 0.2

/**
 * @description text item 的几何盒（视口坐标 scale=1）。
 */
export interface Box { x: number, x2: number, y: number, h: number }

/**
 * @description 判定相邻两个 text item 之间应插入的分隔：
 *              0=无（同一词被拆开，如 kerning 断字），1=空格（同行词间），2=换行（基线跳变）。
 */
export function separatorBetween(prev: Box, cur: Box): 0 | 1 | 2 {
  const lineH = Math.max(prev.h, cur.h)
  if (Math.abs(cur.y - prev.y) > 0.5 * lineH)
    return 2
  if (cur.x - prev.x2 > SPACE_GAP_RATIO * lineH)
    return 1
  return 0
}

/**
 * @description 拉丁字母/数字视为「词内字符」；中文等其它字符处随时可作为词首/词尾边界。
 */
function isLatinWordChar(c: string | undefined): boolean {
  return !!c && /[A-Z0-9]/i.test(c)
}

/**
 * @description 判定是否为「行末连字断词」需接合：换行(sep=2)、上一行以连字符结尾、下一行以小写字母起。
 *              满足时应去掉连字符并按同一个词接合（如 con- / straints → constraints）。
 */
export function isDehyphenJoin(sep: 0 | 1 | 2, tailChar: string | undefined, firstChar: string | undefined): boolean {
  if (sep !== 2)
    return false
  const hyphen = tailChar === '-' || tailChar === '‐' || tailChar === '–'
  return hyphen && !!firstChar && /[a-z]/.test(firstChar)
}

/**
 * @description 长度不变的小写折叠：按码元逐字折叠、多字符折叠只取首字符，保证下标与原串对齐。
 */
function foldCase(s: string): string {
  let out = ''
  for (let i = 0; i < s.length; i++) out += s[i].toLowerCase()[0]
  return out
}

/**
 * @description 规范化文本流上的非重叠前向匹配（查找域共用：worker findRange 与 DOM findQuadsInDom 同源）。
 * @param norm 已规范化的文本流（空白折叠、行末连字已接合，worker buildFlow / DOM buildDomFlow 同规则）。
 * @param query 须按同一规范化折叠过空白。
 * @returns 命中闭区间列表（from/to 为 norm 下标，升序且互不重叠）。
 */
export function findOccurrences(
  norm: string,
  query: string,
  caseSensitive: boolean,
): Array<{ from: number, to: number }> {
  const hay = caseSensitive
    ? norm
    : foldCase(norm)
  const needle = caseSensitive
    ? query
    : foldCase(query)
  const out: Array<{ from: number, to: number }> = []
  if (!needle)
    return out
  let idx = hay.indexOf(needle)
  while (idx >= 0) {
    out.push({ from: idx, to: idx + needle.length - 1 })
    idx = hay.indexOf(needle, idx + needle.length)
  }
  return out
}

/**
 * @description 把命中区间向外扩展到拉丁整词边界（不越过 [rangeFrom, rangeTo]），再去掉首尾空白。
 * @returns 对齐后的闭区间 from/to（若区间被裁空则 to < from）。
 */
export function alignKeywordSpan(
  norm: string,
  from: number,
  to: number,
  rangeFrom: number,
  rangeTo: number,
): { from: number, to: number } {
  let f = from
  let t = to
  while (f > rangeFrom && isLatinWordChar(norm[f - 1]) && isLatinWordChar(norm[f])) f--
  while (t < rangeTo && isLatinWordChar(norm[t + 1]) && isLatinWordChar(norm[t])) t++
  while (f <= t && /\s/.test(norm[f])) f++
  while (t >= f && /\s/.test(norm[t])) t--
  return { from: f, to: t }
}
