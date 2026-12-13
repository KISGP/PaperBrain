import { normalizeDoi } from '@shared/arxiv/domain'

/**
 * @description 为数据库查询和内存索引生成不区分大小写的 DOI 判重键。
 * @param value 原始 DOI。
 * @returns 规范化 DOI，缺失或无效时返回空串。
 */
export function normalizeDoiKey(value: unknown): string {
  return typeof value === 'string'
    ? normalizeDoi(value).toLowerCase()
    : ''
}

/**
 * @description 标题判重键：小写化并折叠连续空白。
 * @param title 原始标题。
 * @returns 规范化标题。
 */
export function normalizePaperTitle(title: unknown): string {
  return String(title ?? '').toLocaleLowerCase().replace(/\s+/g, ' ').trim()
}
