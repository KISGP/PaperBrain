/**
 * @description 文库记录在一个数据源中的字段状态。
 */

export type MergeSnapshot = Record<string, unknown>

/**
 * @description 一条记录在共同基准、本地副本和外部副本中的状态。
 */
export interface ServerChange {
  // 文库记录标识。
  recordId: string
  // 双方最后确认一致的字段状态；无共同基准时为空。
  base: MergeSnapshot | null
  // 本地当前字段状态；记录不存在时为空。
  local: MergeSnapshot | null
  // 外部数据源当前字段状态；记录不存在时为空。
  remote: MergeSnapshot | null
}

/**
 * @description 表示字段存在性和值，支持区分缺失字段与显式空值。
 */
export type MergeValue = { present: false } | { present: true, value: unknown }

/**
 * @description 同一记录字段在两侧均偏离共同基准且结果不同时产生的原始冲突。
 */
export interface MergeConflict {
  // 文库记录标识。
  recordId: string
  // 冲突字段名；$record 表示整条记录与删除操作冲突。
  field: string
  // 共同基准中的字段值。
  base: MergeValue
  // 本地副本中的字段值。
  local: MergeValue
  // 外部副本中的字段值。
  remote: MergeValue
}

/**
 * @description 一条记录可自动传播到本地与外部副本的字段变更。
 */
export interface MergedServerChange {
  // 文库记录标识。
  recordId: string
  // 应用到本地副本的字段补丁；为空表示删除该记录。
  toLocal: MergeSnapshot | null
  // 提交到外部数据源的字段补丁；为空表示删除该记录。
  toRemote: MergeSnapshot | null
}

/**
 * @description 文库合并模块输出的自动变更与待裁决冲突。
 */
export interface ServerMergeResult {
  // 可自动应用的记录字段变更。
  changes: MergedServerChange[]
  // 需由调用方选择策略的原始冲突。
  conflicts: MergeConflict[]
}
