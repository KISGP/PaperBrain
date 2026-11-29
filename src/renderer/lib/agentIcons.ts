// agent 图标资源映射（renderer public 相对路径单一事实源）：设置页清单与阅读窗选择器共用。

/**
 * @description agent id → 图标路径；无图标的 agent 不渲染图标。
 */
const AGENT_ICONS: Record<string, string> = {
  codex: 'assets/chatgpt.svg',
  dsh: 'assets/deepseek.png',
  zcode: 'assets/zcode.png',
  gemini: 'assets/gemini.png',
  claude: 'assets/claude.png',
  opencode: 'assets/opencode.png',
  cursor: 'assets/cursor.svg',
  grok: 'assets/grok.svg',
  kimi: 'assets/kimi.png',
  codebuddy: 'assets/codebuddy.svg',
  qoder: 'assets/qoder.svg',
  qodercn: 'assets/qoder.svg',
  minimax: 'assets/minimax.svg',
  mimo: 'assets/mimo.svg',
  antigravity: 'assets/antigravity.png',
  hermes: 'assets/hermes.png',
}

/**
 * @description 查询 agent 图标资源路径；无图标返回 null。
 */
export function agentIconOf(id: string): string | null {
  return AGENT_ICONS[id] ?? null
}
