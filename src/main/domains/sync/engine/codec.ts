import { createHash } from 'node:crypto'

/**
 * @description 检查普通 JSON 对象。
 * @param value 未信任输入。
 * @returns 非空数组以外的对象时为 true。
 */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * @description 稳定序列化任意 JSON 数据。
 * @param value 待序列化数据。
 * @returns 对象键排序后的 JSON 字符串。
 */
export function stableStringify(value: unknown): string {
  if (Array.isArray(value))
    return `[${value.map(stableStringify).join(',')}]`
  if (isRecord(value)) {
    const keys = Object.keys(value).sort()
    return `{${keys.map(key => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(',')}}`
  }
  return JSON.stringify(value) ?? 'undefined'
}

/**
 * @description 计算文本 SHA-256 摘要。
 * @param value 待摘要文本。
 * @returns 小写十六进制摘要。
 */
export function hashText(value: string): string {
  return createHash('sha256').update(value).digest('hex')
}

/**
 * @description 计算字节数组 SHA-256 摘要。
 * @param bytes 待摘要字节数组。
 * @returns 小写十六进制摘要。
 */
export function hashBytes(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

/**
 * @description 读取错误消息供日志使用。
 * @param error 捕获的错误。
 * @returns 可读错误文本。
 */
export function errorMessage(error: unknown): string {
  return error instanceof Error
    ? error.message
    : String(error)
}
