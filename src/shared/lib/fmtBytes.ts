/**
 * @description 字节数 → 人话大小唯一事实源（main 错误提示与 renderer 列表/详情共用同一口径）。
 * 字节数格式化为 B/KB/MB/GB（1024 进制）。
 * @param n 字节数；null/undefined/NaN 视为无数据。
 * @returns 形如 "12 B" / "3.5 KB" / "1.2 MB" / "1.0 GB"；无数据返回空串（调用方按无数据显示）。
 */

export function fmtBytes(n: number | null | undefined): string {
  if (n == null || Number.isNaN(n))
    return ''
  if (n < 1024)
    return `${n} B`
  if (n < 1024 * 1024) {
    return `${(n / 1024).toFixed(n < 10240
      ? 1
      : 0)} KB`
  }
  if (n < 1024 * 1024 * 1024)
    return `${(n / (1024 * 1024)).toFixed(1)} MB`
  return `${(n / (1024 * 1024 * 1024)).toFixed(1)} GB`
}
