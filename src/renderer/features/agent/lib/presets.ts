/**
 * @description agent 预置消息：空会话时聊天面板输入区上方显示的快捷指令（点击即整条发送）。
 * 存 settings.agentPresets（自由键值段）；未设置时用内置默认，设置页可增删改。AgentPanel 与设置页共用本模块。
 */

export interface AgentPreset { title: string, text: string }

/**
 * @description 内置默认（settings.agentPresets 未设置时生效）。
 */
export const DEFAULT_AGENT_PRESETS: AgentPreset[] = [
  {
    title: '自动批注本篇',
    text: '请通读全文，把关键内容逐条批注出来（核心论点、方法、关键结论、重要证据）。用 get_page_text 逐页读（页码从 1 开始，读到越界为止），用 add_annotation 批注；只做批注，不要读写文件或执行命令。',
  },
  {
    title: '补全笔记',
    text: '请用 list_annotations 列出本篇全部批注，找出其中没有写笔记的划线（comment 为空），逐条结合划线原文与 get_page_text 的所在页上下文写一条中文笔记，用 update_annotation 写回。只补空笔记，不改写已有笔记；没有空笔记的划线时直接说明即可。',
  },
]

/**
 * @description 读侧校验：settings 的 agentPresets 按不可信输入处理，结构不合或标题/正文为空的条目剔除。
 * @param v settings.agentPresets 原值（undefined = 未自定义，返回内置默认）。
 */
export function presetsOf(v: unknown): AgentPreset[] {
  if (!Array.isArray(v))
    return DEFAULT_AGENT_PRESETS
  const out: AgentPreset[] = []
  for (const item of v) {
    if (!item || typeof item !== 'object')
      continue
    const rec = item as Record<string, unknown>
    const title = typeof rec.title === 'string'
      ? rec.title.trim()
      : ''
    const text = typeof rec.text === 'string'
      ? rec.text.trim()
      : ''
    if (title && text)
      out.push({ title, text })
  }
  return out
}
