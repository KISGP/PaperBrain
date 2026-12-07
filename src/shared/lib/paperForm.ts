/**
 * @description 论文表单字符串与 patch 载荷的转换：添加入库与条目编辑共用同一转换，避免两处手抄漂移。
 */

import type { PaperPatch } from '@shared/types'
import { normalizeAuthors } from '@shared/lib/paperOrder'

/**
 * @description 论文字段的表单字符串形态：authors 为逗号分隔原文，year/month/day 为日期输入的数字字符串（空串=未填）；volume/issue/pages 由链接拉取静默预填，表单可不渲染。
 */
export interface PaperFormState {
  title: string
  authors: string
  year: string
  month: string
  day: string
  venue: string
  doi: string
  url: string
  abstract: string
  comment: string
  volume: string
  issue: string
  pages: string
}

/**
 * @description 表单字符串 → 论文 patch 载荷：title 保留必填原文，作者拆分为数组，日期缺项置 null，其余空串置 null（落库清空字段）。
 * @remarks 添加入库（add_paper）与条目编辑（update_paper）共用；月/日区间校验（1-12、1-31、有日必有月）在此收敛，update_paper 主进程侧另有同口径兜底。
 */
export function paperPatchOf(f: PaperFormState): PaperPatch {
  const year = Number(f.year)
  const month = Number(f.month)
  const day = Number(f.day)
  const hasMonth = f.month !== '' && month >= 1 && month <= 12
  return {
    title: f.title.trim(),
    authors: normalizeAuthors(f.authors),
    year: Number.isFinite(year) && year > 0
      ? year
      : null,
    month: hasMonth ? month : null,
    day: hasMonth && f.day !== '' && day >= 1 && day <= 31
      ? day
      : null,
    venue: f.venue.trim() || null,
    abstract: f.abstract.trim() || null,
    doi: f.doi.trim() || null,
    volume: f.volume.trim() || null,
    issue: f.issue.trim() || null,
    pages: f.pages.trim() || null,
    url: f.url.trim() || null,
    comment: f.comment.trim() || null,
  }
}
