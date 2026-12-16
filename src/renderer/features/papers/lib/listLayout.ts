export const LIST_LAYOUT_OPTIONS = [
  { label: '表格', value: 'table' },
  { label: '卡片', value: 'card' },
  { label: '网格', value: 'grid' },
] as const

export type ListLayout = typeof LIST_LAYOUT_OPTIONS[number]['value']

/**
 * @description 从列表布局选项解析设置，旧配置缺省使用表格。
 */
export function listLayoutOf(value: unknown): ListLayout {
  return LIST_LAYOUT_OPTIONS.find(option => option.value === value)?.value ?? 'table'
}
