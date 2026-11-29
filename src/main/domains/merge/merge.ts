import type {
  MergeConflict,
  MergedServerChange,
  MergeSnapshot,
  MergeValue,
  ServerChange,
  ServerMergeResult,
} from './types'

/**
 * @description 三方值比较结果。
 */
export type ThreeWayResult<T>
  = | { kind: 'same', value: T }
    | { kind: 'local', value: T }
    | { kind: 'remote', value: T }
    | { kind: 'conflict', base: T, local: T, remote: T }

/**
 * @description 使用共同基准判断两侧状态相同、单侧变更或冲突。
 * @param base 双方上次确认一致的值。
 * @param local 本机当前值。
 * @param remote 远端当前值。
 * @param equals 值相等判定。
 * @returns 合并分类或保留两侧原值的冲突。
 */
export function classifyThreeWay<T>(
  base: T,
  local: T,
  remote: T,
  equals: (left: T, right: T) => boolean = (left, right) => stableStringify(left) === stableStringify(right),
): ThreeWayResult<T> {
  if (equals(local, remote))
    return { kind: 'same', value: local }
  if (equals(local, base))
    return { kind: 'remote', value: remote }
  if (equals(remote, base))
    return { kind: 'local', value: local }
  return {
    kind: 'conflict',
    base,
    local,
    remote,
  }
}

/**
 * @description 同步合并使用的单条文库记录。
 */
export interface SyncRecord {
  /** 由表名和主键计算的稳定标识。 */
  id: string
  /** 文库表名。 */
  table: string
  /** 复合主键的各列值。 */
  primaryKey: unknown[]
  /** 记录内容；null 表示记录已删除。 */
  row: Record<string, unknown> | null
}

/**
 * @description 三方合并文库变更，输出两侧可应用的字段补丁与原始冲突。
 * @param changes 每条记录的共同基准、本地状态和远端状态。
 * @returns 可自动应用的本地与远端变更，以及等待调用方裁决的冲突。
 */
export function mergeServerChanges(changes: ServerChange[]): ServerMergeResult {
  const mergedChanges: MergedServerChange[] = []
  const conflicts: MergeConflict[] = []

  for (const change of changes) {
    const local = change.local
    const remote = change.remote
    let localTarget = local
    let remoteTarget = remote

    const decision = classifyThreeWay(change.base, local, remote, snapshotsEqual)
    if (decision.kind === 'same')
      continue
    if (decision.kind === 'local') {
      remoteTarget = decision.value
    }
    else if (decision.kind === 'remote') {
      localTarget = decision.value
    }
    else if (local === null || remote === null) {
      conflicts.push({
        recordId: change.recordId,
        field: '$record',
        base: recordValue(change.base),
        local: recordValue(local),
        remote: recordValue(remote),
      })
    }
    else {
      const result = mergeFields(change, conflicts)
      localTarget = result.local
      remoteTarget = result.remote
    }

    const localPatch = makePatch(local, localTarget)
    const remotePatch = makePatch(remote, remoteTarget)
    if (localPatch === undefined && remotePatch === undefined)
      continue
    mergedChanges.push({
      recordId: change.recordId,
      toLocal: localPatch === undefined
        ? {}
        : localPatch,
      toRemote: remotePatch === undefined
        ? {}
        : remotePatch,
    })
  }

  return { changes: mergedChanges, conflicts }
}

/**
 * @description 按字段三方差异合并两条存在的记录。
 * @param change 本地、远端与共同基准状态。
 * @param conflicts 原始字段冲突输出。
 * @returns 两侧自动合并后的完整状态。
 */
function mergeFields(
  change: ServerChange,
  conflicts: MergeConflict[],
): { local: MergeSnapshot, remote: MergeSnapshot } {
  const base = change.base ?? {}
  const local = change.local ?? {}
  const remote = change.remote ?? {}
  const fields = new Set([
    ...Object.keys(base),
    ...Object.keys(local),
    ...Object.keys(remote),
  ])
  const localResult: MergeSnapshot = {}
  const remoteResult: MergeSnapshot = {}

  for (const field of fields) {
    const baseValue = valueAt(base, field)
    const localValue = valueAt(local, field)
    const remoteValue = valueAt(remote, field)
    // updated_at 仅作展示：两侧各自写入即视为不同，不参与冲突裁决
    if (field === 'updated_at') {
      const latest
        = [baseValue, localValue, remoteValue]
          .filter(value => value.present)
          .sort((left, right) => String(left.value ?? '').localeCompare(String(right.value ?? '')))
          .at(-1) ?? { present: false }
      assign(localResult, field, latest)
      assign(remoteResult, field, latest)
      continue
    }
    const decision = classifyThreeWay(baseValue, localValue, remoteValue, valuesEqual)
    if (decision.kind === 'same') {
      assign(localResult, field, decision.value)
      assign(remoteResult, field, decision.value)
    }
    else if (decision.kind === 'remote') {
      assign(localResult, field, decision.value)
      assign(remoteResult, field, decision.value)
    }
    else if (decision.kind === 'local') {
      assign(localResult, field, decision.value)
      assign(remoteResult, field, decision.value)
    }
    else {
      conflicts.push({
        recordId: change.recordId,
        field,
        base: decision.base,
        local: decision.local,
        remote: decision.remote,
      })
      assign(localResult, field, localValue)
      assign(remoteResult, field, remoteValue)
    }
  }

  return { local: localResult, remote: remoteResult }
}

/**
 * @description 创建从当前状态应用到目标状态的字段补丁。
 * @param current 当前记录；null 表示记录不存在。
 * @param target 目标记录；null 表示删除记录。
 * @returns 字段补丁；null 表示删除；undefined 表示无需修改。
 */
function makePatch(
  current: MergeSnapshot | null,
  target: MergeSnapshot | null,
): MergeSnapshot | null | undefined {
  if (snapshotsEqual(current, target))
    return undefined
  if (target === null)
    return null
  if (current === null)
    return { ...target }
  const patch: MergeSnapshot = {}
  for (const [field, value] of Object.entries(target)) {
    if (!valuesEqual(valueAt(current, field), valueAt(target, field)))
      patch[field] = value
  }
  return Object.keys(patch).length
    ? patch
    : undefined
}

/**
 * @description 比较两条记录或记录缺失状态。
 * @param left 左记录。
 * @param right 右记录。
 * @returns 两条记录相同时为 true。
 */
function snapshotsEqual(
  left: MergeSnapshot | null,
  right: MergeSnapshot | null,
): boolean {
  if (left === null || right === null)
    return left === right
  return stableStringify(left) === stableStringify(right)
}

/**
 * @description 读取字段的存在状态和值。
 * @param snapshot 记录快照。
 * @param field 字段名。
 * @returns 存在状态和值。
 */
function valueAt(snapshot: MergeSnapshot, field: string): MergeValue {
  return Object.hasOwn(snapshot, field)
    ? { present: true, value: snapshot[field] }
    : { present: false }
}

/**
 * @description 比较两个字段值，包括字段缺失与显式 null。
 * @param left 左值。
 * @param right 右值。
 * @returns 两值相同时为 true。
 */
function valuesEqual(left: MergeValue, right: MergeValue): boolean {
  if (left.present !== right.present)
    return false
  return !left.present || (right.present && stableStringify(left.value) === stableStringify(right.value))
}

/**
 * @description 将存在的字段值放入目标记录。
 * @param target 目标记录。
 * @param field 字段名。
 * @param value 字段状态。
 */
function assign(target: MergeSnapshot, field: string, value: MergeValue): void {
  if (value.present)
    target[field] = value.value
}

/**
 * @description 将记录状态编码为冲突值。
 * @param snapshot 记录快照；null 表示删除或缺失。
 * @returns 冲突使用的字段状态。
 */
function recordValue(snapshot: MergeSnapshot | null): MergeValue {
  return snapshot === null
    ? { present: false }
    : { present: true, value: snapshot }
}

/**
 * @description 稳定序列化 JSON 值以比较嵌套字段。
 * @param value 待序列化值。
 * @returns 对象键排序后的 JSON。
 */
function stableStringify(value: unknown): string {
  if (Array.isArray(value))
    return `[${value.map(stableStringify).join(',')}]`
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>
    const keys = Object.keys(record).sort()
    return `{${keys.map(key => `${JSON.stringify(key)}:${stableStringify(record[key])}`).join(',')}}`
  }
  return JSON.stringify(value) ?? 'undefined'
}
