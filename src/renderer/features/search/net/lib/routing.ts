/**
 * @description 检索派发路由：按能力表过滤派发目标（排序支持 + 纯筛选消费），并给出空目标时的人话拒绝理由。
 */

import type { SearchFilters } from '@shared/search/filters'
import { SORT_OPTIONS } from '@shared/search/filters'
import {
  sourceCapabilities,
  sourceConsumesFilters,
  sourceSupportsSort,
} from '@shared/search/net/capabilities'

/**
 * @description 路由结果。
 */
export interface RouteDecision {
  /** 实际派发的源 id（能力过滤后，保持传入顺序）。 */
  ids: string[]
  /** ids 为空时的拒绝理由（人话文案）；可派发时为 undefined。 */
  rejectReason?: string
}

/**
 * @description 计算一轮检索的派发目标：不支持的排序不派发；纯筛选（无词）只派发给真正消费至少一项筛选的源。
 * @param activeIds 候选源 id（当前启用且可用）。
 * @param word 检索词（trim 后；空串=纯筛选检索）。
 * @param filters 提交筛选。
 * @returns 派发目标与拒绝理由。
 */
export function routeDispatch(activeIds: string[], word: string, filters: SearchFilters): RouteDecision {
  const caps = activeIds.flatMap((id) => {
    const c = sourceCapabilities(id)
    return c
      ? [
          { id, caps: c },
        ]
      : []
  })
  const sort = filters.sort
  const sortOk = sort
    ? caps.filter(x => sourceSupportsSort(x.caps, sort))
    : caps
  const ids = (word
    ? sortOk
    : sortOk.filter(x => sourceConsumesFilters(x.caps, filters))).map(x => x.id)
  if (ids.length)
    return { ids }
  const label = sort
    ? (SORT_OPTIONS.find(o => o.v === sort)?.label ?? sort)
    : ''
  if (sort && !sortOk.length)
    return { ids: [], rejectReason: `所选来源均不支持${label}排序` }
  if (!word)
    return { ids: [], rejectReason: '所选来源均不支持当前筛选条件' }
  return { ids: [], rejectReason: '没有可用的搜索来源' }
}
