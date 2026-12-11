/**
 * @description agent 图标映射：设置页清单和聊天选择器共用。
 * 未配置图标的 agent 不渲染品牌图形。
 */
import { type SvgIconSource } from '@renderer/lib/svgIcon'
import {
  Claude,
  Cursor,
  Deepseek as DeepSeek,
  Gemini,
  GoogleAntigravity,
  Grok,
  Kimi,
  Minimax as MiniMax,
  NousresearchHermes,
  OpenaiLegacy,
  Opencode as OpenCode,
  Workbuddy,
  XiaomiMimo as XiaomiMiMo,
  Zhipu,
} from '@thesvg/react'

const AGENT_ICONS: Record<string, SvgIconSource> = {
  codex: OpenaiLegacy,
  dsh: DeepSeek,
  zcode: Zhipu,
  gemini: Gemini,
  claude: Claude,
  opencode: OpenCode,
  cursor: Cursor,
  grok: Grok,
  kimi: Kimi,
  codebuddy: Workbuddy,
  qoder: 'assets/qoder.svg',
  qodercn: 'assets/qoder.svg',
  minimax: MiniMax,
  mimo: XiaomiMiMo,
  antigravity: GoogleAntigravity,
  hermes: NousresearchHermes,
};

/**
 * @description 查询 agent 图标来源；无图标时返回 null。
 * @param id agent 标识。
 * @returns SVG 组件或图片路径；无图标时返回 null。
 */
export function agentIconOf(id: string): SvgIconSource | null {
  return AGENT_ICONS[id] ?? null;
}
