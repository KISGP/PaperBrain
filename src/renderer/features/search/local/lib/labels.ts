// 本地检索命中来源的展示名（main 侧 source_kind → 中文标签）。

/**
 * @description 命中来源类型 → 展示名；表外类型由调用方兜底。
 */
export const LOCAL_SOURCE_LABELS: Record<string, string> = {
  title: '题名',
  authors: '作者',
  abstract: '摘要',
  bibliographic: '书目信息',
  attachment_name: '附件文件名',
  venue: '期刊',
  tag: '标签',
  group: '分组',
  annotation: '批注',
  figure: '图表题注',
  formula: '公式',
  reference: '参考文献',
  outline: '大纲',
  pdf: 'PDF 正文',
  attachment: '附件文字',
}
