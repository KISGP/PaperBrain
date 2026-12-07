/**
 * @description 检查未知值是否为可读取字段的非数组对象。
 */

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
