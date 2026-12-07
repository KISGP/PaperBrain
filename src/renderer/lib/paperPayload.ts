/**
 * @description 检索条目 → addPaper 载荷的统一映射：搜索面板入库与聊天卡片入库同源，
 * 字段增删只改此处；两处各自手写映射会漂移成「同一数据两套入库面」。
 * 聚合条目与 agent 检索卡片的 arXiv 键分别经 snake_case/camelCase 产出，此处一次归一。
 * 检索条目映射为 addPaper 载荷（snake_case 契约键）。
 * @param it 检索聚合条目或 agent 检索卡片（缺字段归 null，由 addPaper 侧按不可信输入收敛）。
 * @returns addPaper 载荷。
 */

export function paperPayloadFromItem(it: Record<string, unknown> | null | undefined): Record<string, unknown> {
  if (!it)
    return {}
  const arxiv = (it.arxiv_id ?? it.arxivId) as string | undefined
  return {
    title: it.title || '',
    authors: Array.isArray(it.authors)
      ? it.authors
      : [],
    year: it.year ?? null,
    month: it.month ?? null,
    day: it.day ?? null,
    venue: it.venue ?? null,
    abstract: it.abstract || null,
    doi: it.doi || null,
    arxiv_id: arxiv || null,
    volume: it.volume || null,
    issue: it.issue || null,
    pages: it.pages || null,
    comment: it.comment || null,
    url: it.url || null,
  }
}
