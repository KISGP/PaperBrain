/**
 * @description agent 会话的 PaperBrain MCP 工具分组启停（单一事实源）：mcpServer 过滤 tools/list、
 * 主进程桥拦截调用、设置页渲染清单三方共用。缺省全启用（settings.agentToolGroups 缺项 = 启用）。
 * 工具分组 id。
 */

export type AgentToolGroupId
  = | 'annotate'
    | 'figures'
    | 'canvas'
    | 'formulas'
    | 'library'
    | 'feeds'
    | 'search'
    | 'settings'

/**
 * @description 内置 MCP 工具分组表：id/展示名/说明/组内工具名全集（两个工具面的工具必须全部归组）。
 */
export const AGENT_TOOL_GROUPS: ReadonlyArray<{
  id: AgentToolGroupId
  label: string
  description: string
  tools: readonly string[]
}> = [
  {
    id: 'annotate',
    label: '批注',
    description: '在论文页内高亮/划线并写笔记',
    tools: [
      'add_annotation',
      'update_annotation',
      'list_annotations',
      'get_page_text',
    ],
  },
  {
    id: 'figures',
    label: '图表',
    description: '列出与查看论文插图、表格原图',
    tools: ['list_images', 'read_image'],
  },
  {
    id: 'canvas',
    label: '画布',
    description: '读取与编辑 Excalidraw 画布附件',
    tools: [
      'canvas_describe',
      'canvas_apply',
      'canvas_get',
      'canvas_query',
      'canvas_duplicate',
      'canvas_screenshot',
    ],
  },
  {
    id: 'formulas',
    label: '公式',
    description: '读取 LaTeX 公式',
    tools: ['list_formulas'],
  },
  {
    id: 'library',
    label: '论文库',
    description: '浏览论文清单与详情、批注清单，读取论文正文',
    tools: [
      'list_papers',
      'get_paper',
      'list_paper_annotations',
      'read_paper_text',
    ],
  },
  {
    id: 'feeds',
    label: '订阅与收藏',
    description: '浏览 RSS 订阅条目与词句收藏',
    tools: ['list_rss_feeds', 'list_rss_items', 'list_wordbook'],
  },
  {
    id: 'search',
    label: '论文搜索',
    description: '调用多源学术检索',
    tools: ['search_papers'],
  },
  {
    id: 'settings',
    label: '应用设置',
    description: '读取非敏感应用设置',
    tools: ['get_settings'],
  },
]

/**
 * @description 工具名 → 所属分组 id；未归组工具返回 null（视为不受开关控制，恒可用）。
 */
export function toolGroupOf(tool: string): AgentToolGroupId | null {
  for (const g of AGENT_TOOL_GROUPS) {
    if (g.tools.includes(tool))
      return g.id
  }
  return null
}

/**
 * @description 读分组启用态（settings.agentToolGroups；缺项 = 启用）。
 */
export function toolGroupEnabledOf(
  conf: Record<string, { enabled?: boolean }> | undefined,
  id: AgentToolGroupId,
): boolean {
  return conf?.[id]?.enabled !== false
}
