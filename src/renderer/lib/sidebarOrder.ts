/**
 * @description 侧栏顺序/显隐设置值的通用解析（sidebarSections / sidebarNav 共用一份规则）。
 * 解析顺序设置值：过滤未知 id、去重，并按 defaults 顺序补齐缺失项（保证全集可配置）。
 */

export function readIdOrder<T extends string>(
  value: unknown,
  defaults: ReadonlyArray<T>,
  known: ReadonlySet<T>,
): T[] {
  const raw = Array.isArray(value)
    ? value
    : []
  const out: T[] = []
  for (const v of raw) {
    if (typeof v === 'string' && known.has(v as T) && !out.includes(v as T)) {
      out.push(v as T)
    }
  }
  for (const id of defaults) {
    if (!out.includes(id))
      out.push(id)
  }
  return out
}

/**
 * @description 解析显隐设置值：仅保留已知 id 并去重（不补齐，缺项=未隐藏）。
 */
export function filterKnownIds<T extends string>(value: unknown, known: ReadonlySet<T>): T[] {
  const raw = Array.isArray(value)
    ? value
    : []
  const out: T[] = []
  for (const v of raw) {
    if (typeof v === 'string' && known.has(v as T) && !out.includes(v as T)) {
      out.push(v as T)
    }
  }
  return out
}
