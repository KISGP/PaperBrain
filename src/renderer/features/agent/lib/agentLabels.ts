/** @description ACP 显示名称转换，未知名称保留原文。 */
const MODE_LABELS: Record<string, string> = {
  'read only': '只读',
  'workspace access': '工作区访问',
  'auto review': '自动审核',
  'full access': '完全访问',
  'danger full access': '完全访问',
  'default': '默认',
  'plan': '计划',
  'planning': '计划',
  'ask': '询问',
  'agent': '代理',
  'accept edits': '自动接受编辑',
  'bypass permissions': '跳过权限确认',
}

/**
 * @description 判断模式是否为完全访问，用于显示危险提示。
 * @param id Agent 提供的模式标识。
 * @param name Agent 提供的模式名称。
 * @returns 标识或名称明确表示完全访问时返回 true。
 */
export function isFullAccessMode(id: string, name: string): boolean {
  return [id, name].some((value) => {
    const key = value.trim().toLowerCase().replace(/[_-]+/g, ' ')
    return key === 'full access' || key === 'danger full access' || key === '完全访问'
  })
}

const REASONING_LABELS: Record<string, string> = {
  none: '无',
  minimal: '极低',
  low: '低',
  medium: '中',
  high: '高',
  xhigh: '极高',
  max: '最高',
}

/**
 * @description 转换 Agent 模式的显示名称，保留协议中的原始标识。
 * @param name Agent 提供的模式名称。
 * @returns 已知名称的中文或原始名称。
 */
export function agentModeLabel(name: string): string {
  const key = name.trim().toLowerCase().replace(/[_-]+/g, ' ')
  return Object.hasOwn(MODE_LABELS, key)
    ? MODE_LABELS[key]
    : name
}

/**
 * @description 转换推理等级的显示名称。
 * @param name Agent 提供的推理等级名称。
 * @returns 已知等级的中文或原始名称。
 */
export function agentReasoningLabel(name: string): string {
  const key = name.trim().toLowerCase()
  return Object.hasOwn(REASONING_LABELS, key)
    ? REASONING_LABELS[key]
    : name
}
