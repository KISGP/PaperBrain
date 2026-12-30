/**
 * @description 论文排序值与比较器：主进程窗口查询与渲染层列表排序共用同一口径，避免两处分页顺序漂移。
 */

import { type Paper, PAPER_SORT_KEYS, type PaperSortDir, type PaperSortKey, type Tag } from '@shared/types'

/**
 * @description 校验窗口查询与本地列配置使用的排序键。
 */
export function isPaperSortKey(value: unknown): value is PaperSortKey {
  return typeof value === 'string' && (PAPER_SORT_KEYS as readonly string[]).includes(value)
}

/**
 * @description 标签 id → 标签行的索引（路径解析复用；一次构建多次查）。
 * @param tags 全量标签字典。
 * @returns id → 标签行的 Map。
 */
export function buildTagIndex(tags: Tag[]): Map<string, Tag> {
  return new Map(tags.map(t => [t.id, t] as const))
}

/**
 * @description 单个标签的全路径串（祖先链以「 / 」连接，与建链输入语法一致）。
 * @param index 标签索引。
 * @param id 标签 id。
 * @returns 路径串；索引内无此 id 时为空串。
 * @remarks 字典外 id 与悬挂父引用按截断链处理，父链成环时按已访问集合截断。
 */
export function tagPathIn(index: Map<string, Tag>, id: string): string {
  const parts: string[] = []
  const seen = new Set<string>()
  let cur = index.get(id)
  while (cur && !seen.has(cur.id)) {
    seen.add(cur.id)
    parts.unshift(cur.name)
    cur = cur.parentId
      ? index.get(cur.parentId)
      : undefined
  }
  return parts.join(' / ')
}

/**
 * @description 论文挂接标签的全路径显示串（列表标签列与排序取值共用）。
 * @param p 论文行（列表形态）。
 * @param index 标签索引。
 * @returns 非空路径串数组。
 */
export function tagPathsOf(p: Paper | null | undefined, index: Map<string, Tag>): string[] {
  if (!p?.tagIds?.length)
    return []
  return p.tagIds.map(id => tagPathIn(index, id)).filter(s => s !== '')
}

/**
 * @description 作者字段归一化为字符串数组。
 * @param a 作者原值（数组、分隔串或空；不限于论文行）。
 * @returns 去空后的作者名数组。
 */
export function normalizeAuthors(a: unknown): string[] {
  if (Array.isArray(a))
    return a.filter(Boolean).map(String)
  if (typeof a === 'string') {
    return a
      .split(/[,，;；]/)
      .map(s => s.trim())
      .filter(Boolean)
  }
  return []
}

/**
 * @description 作者显示串：归一后逗号连接。
 * @param p 论文行。
 * @returns 作者串；无作者为空串。
 */
export function authorsText(p?: Paper | null): string {
  return normalizeAuthors(p?.authors).join(', ')
}

/**
 * @description 作者摘要行：归一后取前三人逗号连接，超三人补「等」。
 * @param a 作者原值（数组、分隔串或空；不限于论文行）。
 * @returns 格式化文本；空清单返回空串。
 */
export function authorsSummary(a: unknown): string {
  const list = normalizeAuthors(a)
  if (!list.length)
    return ''
  return list.slice(0, 3).join(', ') + (list.length > 3
    ? ' 等'
    : '')
}

/**
 * @description 出版日期的数值排序键：year*10000 + month*100 + day（缺月日按 0，同年无月排最前）。
 * @param p 论文行。
 * @returns 排序键；无年份返回 null。
 */
export function dateSortValue(p: Paper | null | undefined): number | null {
  const y = p?.year
  if (typeof y !== 'number' || !Number.isFinite(y))
    return null
  const m = typeof p?.month === 'number'
    ? p.month
    : 0
  const d = typeof p?.day === 'number'
    ? p.day
    : 0
  return y * 10000 + m * 100 + d
}

/**
 * @description 入库时间戳解析为毫秒：兼容毫秒数字符串与 ISO 字符串两种存储形态。
 * @param createdAt 存储的入库时间戳。
 * @returns 毫秒值；缺失或无法解析返回 null。
 */
export function parseTimestampMs(createdAt: string | null | undefined): number | null {
  if (!createdAt)
    return null
  const n = Number(createdAt)
  const ms = Number.isFinite(n) && n > 0
    ? n
    : Date.parse(createdAt)
  return Number.isFinite(ms)
    ? ms
    : null
}

/**
 * @description 添加日期的数值排序键：入库时间戳毫秒值（完整时刻精确排）。
 * @param p 论文行。
 * @returns 毫秒值；无法解析返回 null。
 */
export function addedDateSortValue(p: Paper | null | undefined): number | null {
  return parseTimestampMs(p?.createdAt)
}

/**
 * @description 单列排序取值：缺失（空串/空/null）返回 null，排序时恒沉底。
 * @param p 论文行。
 * @param key 排序列。
 * @param index 标签索引（tags 列取值用）。
 * @returns 字符串或数值排序值；缺失为 null。
 */
export function paperSortValue(
  p: Paper,
  key: PaperSortKey,
  index: Map<string, Tag>,
): string | number | null {
  switch (key) {
    case 'title':
      return p.title || null
    case 'titleTranslation':
      return p.titleTranslation || null
    case 'authors':
      return authorsText(p) || null
    case 'year':
      return dateSortValue(p)
    case 'addedAt':
      return addedDateSortValue(p)
    case 'lastReadAt':
      return parseTimestampMs(p.lastReadAt)
    case 'readingSeconds':
      return p.readingSeconds ?? 0
    case 'venue':
      return p.venue?.trim() || null
    case 'tags':
      return tagPathsOf(p, index).join(' ') || null
  }
}

/**
 * @description 两个排序值的比较：缺失值（null）无论升降序都排最后；字符串按中文 locale。
 * @param va 取值 A。
 * @param vb 取值 B。
 * @param dir 排序方向。
 * @returns 比较值。
 */
function compareSortValues(
  va: string | number | null,
  vb: string | number | null,
  dir: PaperSortDir,
): number {
  const ra = va === null
    ? 1
    : 0
  const rb = vb === null
    ? 1
    : 0
  if (ra !== rb)
    return ra - rb
  if (va === null || vb === null)
    return 0
  let c: number
  if (typeof va === 'number' && typeof vb === 'number')
    c = va - vb
  else c = String(va).localeCompare(String(vb), 'zh')
  return dir === 'desc'
    ? -c
    : c
}

/**
 * @description 按列排序论文副本（不改入参数组）。
 * @param list 待排论文数组。
 * @param key 排序列（null 时原样返回）。
 * @param dir 排序方向。
 * @param index 标签索引（tags 列取值用）。
 * @returns 排序后的新数组。
 * @remarks 先把每行的排序值算一次再排，避免比较器内重复构建标签路径串。
 */
export function sortPapers(
  list: Paper[],
  key: PaperSortKey | null,
  dir: PaperSortDir,
  index: Map<string, Tag>,
): Paper[] {
  if (!key)
    return list
  const decorated = list.map(row => ({
    row,
    v: paperSortValue(row, key, index),
  }))
  decorated.sort((a, b) => compareSortValues(a.v, b.v, dir))
  return decorated.map(d => d.row)
}
