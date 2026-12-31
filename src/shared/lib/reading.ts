/**
 * @description 阅读曲线可用的最大自然日数，包含今天。
 */
export const READING_DAY_COUNT = 30

export const DEFAULT_READING_RANGE = 7
export const READING_RANGES = [DEFAULT_READING_RANGE, 14, READING_DAY_COUNT] as const

/**
 * @description 将阅读记录范围限制在可选天数内，旧配置默认显示近七天。
 */
export function readingRangeOf(value: unknown) {
  return READING_RANGES.find(days => days === value) ?? DEFAULT_READING_RANGE
}

/** PDF 阅读器在一次上报周期内采集的进度证据。 */
export interface ReadingDelta {
  /** 文档页数及逐页文本量。 */
  doc?: { totalPages: number, pageChars: number[] }
  /** 聚焦阅读秒数，双页视图也只计一次。 */
  activeSeconds?: number
  /** 逐页停留秒数，仅用于进度评分。 */
  dwell?: Record<string, number>
}

/** 按论文汇总的只读统计。 */
export interface ReadingStats {
  /** 所有日期的累计秒数。 */
  readingSeconds: number
  /** 仅传输曲线需要的日期。 */
  readingDays: Record<string, number>
}

/**
 * @description 按设备本地日历计算日期，避免 UTC 换日或夏令时造成偏移。
 * @param date 本地时间。
 * @param offset 相对日期偏移。
 * @returns 年月日字符串。
 */
export function readingDay(date: Date, offset = 0): string {
  const d = new Date(date.getFullYear(), date.getMonth(), date.getDate() + offset, 12)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
