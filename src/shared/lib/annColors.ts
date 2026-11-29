// 标注色板唯一来源：整张色板存 settings.annotationColors（条目 {c, desc?}，desc 为语义描述，
// AI 批注按描述选色、设置页可增删改排序）。无「内置/用户」双轨：种子四色即初始默认，
// 首次改动后整表落库；读侧按不可信输入校验（非法条目剔除）、空表兜底种子、同色去重保序。
// 消费方：PageView 选字浮条 / 批注卡右键改色、AnnotationList 右键改色、Settings 色板管理、agent MCP 工具描述。

/**
 * @description 色板条目（c=HEX 色，desc=可选语义描述，AI 批注按描述选色）。
 */
export interface AnnColor { c: string, desc?: string }

/**
 * @description 种子色板：无 settings 时与空表兜底；desc 为开箱默认语义（设置页可改）。
 */
const SEED_ANN_COLORS: readonly AnnColor[] = [
  { c: '#f5c542', desc: '核心观点' },
  { c: '#4bbf6b', desc: '方法/技术路线' },
  { c: '#2383e2', desc: '数据/证据' },
  { c: '#eb5757', desc: '问题/局限' },
] as const

/**
 * @description 新建批注缺省色（种子第一色）。
 */
export const DEFAULT_ANN_COLOR = SEED_ANN_COLORS[0].c

const HEX_RE = /^#[0-9a-f]{6}$/i

/**
 * @description settings.annotationColors → 色板。读侧按不可信输入校验：结构不合的条目剔除、同色去重保序、空表兜底种子。
 */
export function annColorsOf(settings?: Record<string, unknown> | null): AnnColor[] {
  const raw = settings?.annotationColors
  if (!Array.isArray(raw))
    return [...SEED_ANN_COLORS]
  const out: AnnColor[] = []
  const seen = new Set<string>()
  for (const item of raw) {
    if (!item || typeof item !== 'object')
      continue
    const rec = item as Record<string, unknown>
    const c = typeof rec.c === 'string'
      ? rec.c.trim()
      : ''
    const desc = typeof rec.desc === 'string'
      ? rec.desc.trim()
      : ''
    if (!HEX_RE.test(c))
      continue
    const entry: AnnColor = desc
      ? {
          c: c.toLowerCase(),
          desc,
        }
      : {
          c: c.toLowerCase(),
        }
    if (seen.has(entry.c))
      continue
    seen.add(entry.c)
    out.push(entry)
  }
  return out.length > 0
    ? out
    : [...SEED_ANN_COLORS]
}
