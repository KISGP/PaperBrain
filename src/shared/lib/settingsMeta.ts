/**
 * @description 数值型设置的默认值与合法区间唯一事实源：主进程读取钳制、renderer 设置页控件
 * 与消费端回落全部同源，禁止各侧手抄字面量。
 * 提取池：区域渲染/业务提取并行工作进程数区间。
 */

export const EXTRACT_CONCURRENCY = { def: 1, min: 1, max: 4 } as const

/** 检测池：版面检测并行工作进程数区间。 */
export const DETECT_CONCURRENCY = { def: 2, min: 1, max: 4 } as const

/** 翻译并发闸档位：设置页选项清单，区间随首尾派生。 */
export const TRANSLATE_CONCURRENCY_GEARS = [1, 2, 4, 8] as const

/** 翻译并发闸容量区间（全局 LLM 请求同时上限，跨论文共享）。 */
export const TRANSLATE_CONCURRENCY = {
  def: 4,
  min: TRANSLATE_CONCURRENCY_GEARS[0],
  max: TRANSLATE_CONCURRENCY_GEARS[TRANSLATE_CONCURRENCY_GEARS.length - 1],
} as const

/** 搜索缓存 TTL（分钟）默认值，0 表示不缓存。 */
export const SEARCH_CACHE_TTL_DEF = 5

/** 翻译缓存 TTL（分钟）默认值，0 表示永不过期。 */
export const TRANSLATE_CACHE_TTL_DEF = 30

/**
 * @description LaTeX 临时预览保留天数可选值。
 */
export const LATEX_PREVIEW_RETENTION_DAYS = [1, 7, 30] as const

/**
 * @description LaTeX 临时预览保留天数默认值。
 */
export const LATEX_PREVIEW_RETENTION_DEFAULT = 7

/**
 * @description Overleaf 自动同步间隔分钟档位：设置页与工作区设置弹窗共用选项清单。
 */
export const LATEX_OVERLEAF_AUTO_SYNC_MINUTES = [1, 5, 15, 30] as const

/**
 * @description Overleaf 自动同步间隔默认值（分钟）。
 */
export const LATEX_OVERLEAF_AUTO_SYNC_MINUTES_DEFAULT = 5

/**
 * @description 把任意值归一到档位清单中的合法档位，不在清单内时回落默认值。
 * @param v 原始值（可能来自设置 JSON 的任意类型）。
 * @param gears 合法档位清单。
 * @param def 回落默认值。
 * @returns 清单内的档位值。
 */
export function pickGear(v: unknown, gears: readonly number[], def: number): number {
  const n = Number(v)
  return gears.includes(n)
    ? n
    : def
}

/**
 * @description 把任意值钳制到 [min, max] 整数区间，非有限数回落默认值。
 * @param v 原始值（可能来自设置 JSON 的任意类型）。
 * @param range 合法区间与默认值。
 * @returns 钳制后的整数。
 */
export function clampRange(
  v: unknown,
  range: { def: number, min: number, max: number },
): number {
  const n = Math.round(Number(v))
  if (!Number.isFinite(n))
    return range.def
  return Math.min(range.max, Math.max(range.min, n))
}
