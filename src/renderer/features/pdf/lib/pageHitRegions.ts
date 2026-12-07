/**
 * @description 页面命中层（「添加到聊天」hover/右键 + 公式点击的唯一几何源）：
 * 页缓存检测框（合并区域）与已识别公式按矩形重叠匹配合并成单一命中表——
 * 已识别公式以识别 region 为准（点击与公式面板所见一致），hover 高亮与点击同源，无门控泄漏。
 * 命中层只提供注册机制，不含业务工具清单——各工具在自己定义处登记关注的区域类，
 * 多工具注册同类天然去重，显隐由启用态查询推导。
 */

import { type AttachRegion, type FormulaItem, type FormulaRegionRect } from '@shared/types'

/**
 * @description 命中区域类。
 */
export type PageHitKind = 'formula' | 'figure' | 'table'

/**
 * @description 工具注册表（id → 关注的区域类）；模块级单例，重复注册同 id 覆盖。
 */
const registeredTools = new Map<string, readonly PageHitKind[]>()

/**
 * @description 工具注册自己命中的区域类（提取范围由工具自行决定；在工具定义处调用）。
 * @param id 工具 id（消费方启用态接线的键）。
 * @param kinds 该工具关注的区域类清单。
 */
export function registerHitTool(id: string, kinds: readonly PageHitKind[]): void {
  registeredTools.set(id, kinds)
}

/**
 * @description 任一启用工具注册了该区域类（区域显隐判定）。
 * @param kind 区域类。
 * @param enabled 各工具的启用态（id → 是否开启）。
 */
export function kindRequested(kind: PageHitKind, enabled: ReadonlyMap<string, boolean>): boolean {
  for (const [id, kinds] of registeredTools) {
    if (kinds.includes(kind) && (enabled.get(id) ?? false))
      return true
  }
  return false
}

/**
 * @description 单条页面命中区域：检测框合并区域或已识别公式，kind 决定可用的交互语义。
 */
export interface PageHitRegion {
  /** 区域类型：公式可点击（拾取开）/可右键添加；图表仅右键添加 */
  kind: PageHitKind
  /** 命中矩形（版面检测页面坐标 pt，y 向下） */
  rect: FormulaRegionRect
  /** 展示标签（「图 2 · 第 3 页」） */
  label: string
  /** 匹配到的已识别公式（kind=formula 且有识别记录时存在；点击开面板用） */
  identified?: FormulaItem
}

/**
 * @description 矩形面积（pt²）。
 */
function rectArea(r: FormulaRegionRect): number {
  return Math.max(0, r.x2 - r.x1) * Math.max(0, r.y2 - r.y1)
}

/**
 * @description 两矩形交集面积（pt²）。
 */
function overlapArea(a: FormulaRegionRect, b: FormulaRegionRect): number {
  return (
    Math.max(0, Math.min(a.x2, b.x2) - Math.max(a.x1, b.x1))
    * Math.max(0, Math.min(a.y2, b.y2) - Math.max(a.y1, b.y1))
  )
}

/**
 * @description 构建单页命中表：图表区域直入；公式区域吸附重叠最大的已识别公式
 * （交集 > 半数较小面积视为同一公式，几何取识别 region）；无检测对应物的已识别公式
 * 以识别 region 自建条目（页缓存缺失/漂移时点击仍可用）。
 * @param regions 页缓存合并区域（pageRegions 返回）。
 * @param formulas 本页已识别公式（含 region 者）。
 * @returns 命中表（引用稳定，供命中比较与 hover 状态持有）。
 */
export function buildPageHitRegions(regions: AttachRegion[], formulas: FormulaItem[]): PageHitRegion[] {
  const identified = formulas.filter(f => f.region)
  const matched = new Set<string>()
  const out: PageHitRegion[] = regions.map((r) => {
    if (r.kind !== 'formula')
      return { kind: r.kind, rect: r.rect, label: r.label }
    let best: FormulaItem | null = null
    let bestArea = 0
    for (const f of identified) {
      if (matched.has(f.id))
        continue
      const a = overlapArea(r.rect, f.region!)
      if (a > bestArea) {
        bestArea = a
        best = f
      }
    }
    if (best && bestArea > 0.5 * Math.min(rectArea(r.rect), rectArea(best.region!))) {
      matched.add(best.id)
      return {
        kind: 'formula',
        rect: best.region!,
        label: r.label,
        identified: best,
      }
    }
    return { kind: 'formula', rect: r.rect, label: r.label }
  })
  for (const f of identified) {
    if (!matched.has(f.id)) {
      out.push({
        kind: 'formula',
        rect: f.region!,
        label: `公式 · 第 ${f.page} 页`,
        identified: f,
      })
    }
  }
  return out
}

/**
 * @description 命中判定：归一化点（0..1）落在哪个区域内（先到先得，构建序即页面上→下）。
 * @returns 未命中任何区域返回 null。
 */
export function hitRegionAt(
  regions: PageHitRegion[],
  point: { x: number, y: number },
  pageWidth: number,
  pageHeight: number,
): PageHitRegion | null {
  if (pageWidth <= 0 || pageHeight <= 0)
    return null
  for (const r of regions) {
    if (
      point.x >= r.rect.x1 / pageWidth
      && point.x <= r.rect.x2 / pageWidth
      && point.y >= r.rect.y1 / pageHeight
      && point.y <= r.rect.y2 / pageHeight
    ) {
      return r
    }
  }
  return null
}
