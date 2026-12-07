import type { DbHandle } from '@main/infra/db/client'
import { paperFileAnnotations } from '@main/domains/papers'

/**
 * @description list_annotations 的清单条目：id/类型/页码/笔记/摘录文本；quads 几何坐标不外发（模型无用，控制输出体积）。
 */
export interface AnnListItem {
  id: string
  kind: string
  page: number
  comment: string
  segments: Array<{ page: number, text: string }>
}

/**
 * @description 标注行压成模型侧清单条目（写笔记的原文依据是 segments[].text）。
 * @param a 标注行。
 * @returns 供模型与聊天卡片使用的稳定字段集。
 */
export function toAnnListItem(a: Record<string, unknown>): AnnListItem {
  const segs = Array.isArray(a.segments)
    ? (a.segments as Array<Record<string, unknown>>)
    : []
  return {
    id: String(a.id ?? ''),
    kind: String(a.kind ?? 'highlight'),
    page: Number(a.page ?? 0),
    comment: String(a.comment ?? ''),
    segments: segs.map(s => ({
      page: Number(s.page ?? 0),
      text: String(s.text ?? ''),
    })),
  }
}

/**
 * @description 论文批注清单取数（list_annotations / list_paper_annotations 共用实现）：
 *   按文件名定位附件（缺省取主 PDF），可按「无笔记」过滤后投影为模型侧条目。
 * @param handle 主库句柄。
 * @param paperId 论文 id。
 * @param fileName 附件文件名；空串取主 PDF 附件。
 * @param onlyEmpty 仅返回笔记为空的标注（agent 补写笔记场景）。
 * @returns 附件是否定位（attached）、过滤前总数与投影后的条目清单。
 */
export function listPaperAnnotations(
  handle: DbHandle,
  paperId: string,
  fileName: string,
  onlyEmpty: boolean,
): { total: number, annotations: AnnListItem[], attached: boolean } {
  const { attached, rows } = paperFileAnnotations(handle, paperId, fileName, {
    fallbackDefaultPdf: true,
  })
  if (!attached)
    return { total: 0, annotations: [], attached: false }
  const list = onlyEmpty
    ? rows.filter(a => !String(a.comment ?? '').trim())
    : rows
  return {
    total: rows.length,
    annotations: list.map(toAnnListItem),
    attached: true,
  }
}
