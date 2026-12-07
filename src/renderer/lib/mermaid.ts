import { resolvedTheme } from '@renderer/lib/theme'
import { type DiagramPlugin, type MermaidInstance } from '@streamdown/mermaid'
import { type MermaidConfig } from 'mermaid'

// 各图型关闭 useMaxWidth：svg 输出固定 px 宽高，舞台按该原始尺寸计算缩放。
const FIXED_SIZE_DIAGRAMS = {
  'flowchart': { useMaxWidth: false },
  'sequence': { useMaxWidth: false },
  'gantt': { useMaxWidth: false },
  'journey': { useMaxWidth: false },
  'timeline': { useMaxWidth: false },
  'class': { useMaxWidth: false },
  'state': { useMaxWidth: false },
  'er': { useMaxWidth: false },
  'pie': { useMaxWidth: false },
  'quadrantChart': { useMaxWidth: false },
  'xyChart': { useMaxWidth: false },
  'requirement': { useMaxWidth: false },
  'architecture': { useMaxWidth: false },
  'mindmap': { useMaxWidth: false },
  'ishikawa': { useMaxWidth: false },
  'kanban': { useMaxWidth: false },
  'gitGraph': { useMaxWidth: false },
  'c4': { useMaxWidth: false },
  'sankey': { useMaxWidth: false },
  'packet': { useMaxWidth: false },
  'block': { useMaxWidth: false },
  'eventmodeling': { useMaxWidth: false },
  'treeView': { useMaxWidth: false },
  'radar': { useMaxWidth: false },
  'venn': { useMaxWidth: false },
  'wardley-beta': { useMaxWidth: false },
  'cynefin': { useMaxWidth: false },
  'railroad': { useMaxWidth: false },
} satisfies MermaidConfig

let pluginPromise: Promise<DiagramPlugin> | null = null
let renderSeq = 0

/**
 * @description 懒加载 mermaid 渲染插件（适配器包静态打包 mermaid，必须动态 import 保持按需 chunk）。
 * @returns 已按离线安全默认初始化（strict 安全级、禁 HTML 标签、不渲染错误炸弹图）的 mermaid 适配器。
 */
export function loadMermaidPlugin(): Promise<DiagramPlugin> {
  pluginPromise ??= import('@streamdown/mermaid')
    .then(m =>
      m.createMermaidPlugin({
        // 保留 mermaid 原生字体外观；主题由每次渲染的 config 按深浅注入。
        useMermaidDefaults: true,
        config: {
          startOnLoad: false,
          securityLevel: 'strict',
          suppressErrorRendering: true,
          ...FIXED_SIZE_DIAGRAMS,
        },
      }),
    )
    // 首败即清空缓存：rejected Promise 不作永久占位，下次调用重建加载
    .catch((error: unknown) => {
      pluginPromise = null
      throw error
    })
  return pluginPromise
}

/**
 * @description 编辑器侧渲染：输出固定尺寸 svg，语法错误向上抛出由调用方呈现错误态。
 * @param source mermaid 源码。
 * @param dark 深色主题时用 mermaid dark 配色。
 * @returns 含内联样式的 svg 字符串（mermaid 内置 DOMPurify 清洗，可直接注入 DOM）。
 */
export async function renderMermaidSvg(source: string, dark: boolean): Promise<string> {
  const plugin = await loadMermaidPlugin()
  const { svg } = await plugin
    .getMermaid({
      theme: dark ? 'dark' : 'default',
    })
    .render(nextMermaidRenderId(), source)
  return svg
}

/**
 * @description Streamdown 图表插件：getMermaid 契约要求同步返回实例，首渲染时才拉起 mermaid chunk；
 * 未显式传主题（图内 frontmatter 优先）时跟随应用深浅。
 */
export const mermaidDiagramPlugin: DiagramPlugin = {
  name: 'mermaid',
  type: 'diagram',
  language: 'mermaid',
  getMermaid: (config) => {
    let pending: MermaidConfig | undefined
    const instance: MermaidInstance = {
      initialize(next) {
        pending = next
      },
      async render(id, source) {
        const plugin = await loadMermaidPlugin()
        // mermaid 主题枚举无 light，浅色即 default
        const theme = pending?.theme ?? config?.theme ?? (resolvedTheme() === 'dark'
          ? 'dark'
          : 'default')
        return plugin.getMermaid({
          ...config,
          ...pending,
          theme,
        }).render(id, source)
      },
    }
    return instance
  },
}

function nextMermaidRenderId(): string {
  renderSeq += 1
  return `pb-mermaid-${renderSeq}-${Date.now().toString(36)}`
}
