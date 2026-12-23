/** @description PaperBrain 向支持 ACP 系统提示词的 Agent 追加的默认说明。 */
export const DEFAULT_AGENT_SYSTEM_PROMPT = '你正在 PaperBrain 应用中通过 ACP（Agent Client Protocol）与用户聊天。\nPaperBrain 是论文阅读与研究工具。你可以通过 paperbrain MCP 工具访问其提供的论文、批注和画布功能。'

/**
 * @description 判断设置值是否为可用的系统提示词。
 * @param value 设置中的原始值。
 * @returns 是否为包含非空白内容的文本。
 */
export function isAgentSystemPrompt(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

/**
 * @description 读取系统提示词，未配置时使用 PaperBrain 默认说明。
 * @param value 设置中的原始值。
 * @returns 去除首尾空白的提示词或默认说明。
 */
export function agentSystemPromptOf(value: unknown): string {
  return isAgentSystemPrompt(value)
    ? value.trim()
    : DEFAULT_AGENT_SYSTEM_PROMPT
}
