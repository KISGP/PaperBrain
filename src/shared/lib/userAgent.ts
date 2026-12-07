/**
 * @description 出站请求 User-Agent 唯一事实源：版本段单点维护，各域按场景派生。
 * 应用 UA 基串（产品名 + 版本段）。
 */

export const APP_UA = 'PaperBrain/0.3'

/**
 * @description 按请求场景派生带后缀的 UA。
 * @param scope 场景标识（如 "rss"、"paper search"）。
 * @returns 形如 "PaperBrain/0.3 (rss)" 的 UA 串。
 */
export function scopedUa(scope: string): string {
  return `${APP_UA} (${scope})`
}
