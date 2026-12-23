/**
 * @description agent 域命令：ACP 面板（阅读窗/独立聊天窗/全局聊天页共用）。
 * 流式 agent-update / agent-annotate-request 事件流见 AgentService。
 */

import { type Cmd } from '@main/app/backend'
import { type AnnotateResolve } from '@main/domains/agent/types'
import { type ChatMessage, type PromptPart } from '@shared/types'

export const commands: Record<string, Cmd> = {
  agent_list: (d, a) => d.agent.listAgents(a?.deep === true, a?.refresh === true),
  agent_test: (d, a) => d.agent.testConnection(String(a.agentId ?? '')),
  agent_pick_engine_dir: d => d.dialog.showPickDir(),
  agent_verify_engine_dir: (d, a) => d.agent.verifyEngineDir(String(a.dir ?? ''), String(a.agentId ?? 'codex')),
  agent_prompt: (d, a) => {
    const parts = Array.isArray(a.parts)
      ? (a.parts as PromptPart[])
      : []
    return d.agent.prompt(String(a.sessionId), parts)
  },
  agent_cancel: (d, a) => d.agent.cancel(String(a.sessionId)),
  agent_set_config_option: (d, a) =>
    d.agent.setConfigOption(
      String(a.sessionId ?? ''),
      String(a.configId ?? ''),
      (a.value ?? '') as string | boolean,
    ),
  agent_set_mode: (d, a) => d.agent.setMode(String(a.sessionId ?? ''), String(a.modeId ?? '')),
  agent_permission_resolve: (d, a) =>
    d.agent.resolvePermission(String(a.requestId ?? ''), a.optionId == null
      ? null
      : String(a.optionId)),
  agent_annotate_resolve: (d, a) => {
    d.agent.resolveAnnotate(a as unknown as AnnotateResolve)
    return { ok: true }
  },

  /* 聊天会话（chats.sqlite 持久化；全局会话不带论文参数，面板会话带 paperId/fileName） */
  chat_session_create: (d, a) =>
    d.agent.createChatSession(
      String(a.agentId ?? ''),
      a.paperId == null
        ? undefined
        : String(a.paperId),
      a.fileName == null
        ? undefined
        : String(a.fileName),
    ),
  chat_session_ensure: (d, a) => {
    const { paperId, fileName, agentId } = a
    if (typeof paperId !== 'string' || !paperId || typeof fileName !== 'string' || !fileName)
      throw new Error('自动初始化会话需要论文 ID 和文件名')
    if (agentId !== undefined && (typeof agentId !== 'string' || !agentId))
      throw new Error('默认 agent ID 无效')
    return d.agent.ensurePaperChatSession(paperId, fileName, agentId)
  },
  chat_session_list: d => d.agent.listChatSessions(),
  chat_session_rename: (d, a) => d.agent.renameChatSession(String(a.id ?? ''), String(a.title ?? '')),
  chat_session_set_agent: (d, a) => d.agent.setChatAgent(String(a.id ?? ''), String(a.agentId ?? '')),
  chat_session_delete: (d, a) => d.agent.deleteChatSession(String(a.id ?? '')),
  chat_messages_list: (d, a) => d.agent.listChatMessages(String(a.sessionId ?? '')),
  chat_recovery_list: (d, a) => d.agent.listChatRecoveryMarkers(String(a.chatId ?? '')),
  chat_recovery_dismiss: (d, a) => d.agent.dismissChatRecoveryMarker(String(a.chatId ?? ''), Number(a.beforeSeq)),
  chat_messages_save: (d, a) =>
    d.agent.saveChatMessages(String(a.sessionId ?? ''), (a.messages ?? []) as ChatMessage[]),
  chat_messages_append: (d, a) =>
    d.agent.appendChatMessage(String(a.sessionId ?? ''), a.message as ChatMessage),
  chat_messages_upsert: (d, a) =>
    d.agent.upsertChatMessage(String(a.sessionId ?? ''), a.message as ChatMessage),
  chat_messages_complete_turn: (d, a) =>
    d.agent.completeChatTurn(String(a.sessionId ?? ''), Number(a.userSeq)),
  agent_chat_open: (d, a) =>
    d.agent.openChatSession(
      String(a.agentId ?? ''),
      String(a.chatId ?? ''),
      Array.isArray(a.pages)
        ? (a.pages as string[])
        : undefined,
      a.seedBeforeSeq === undefined
        ? undefined
        : Number(a.seedBeforeSeq),
    ),
  agent_chat_close: (d, a) => d.agent.closeChatSession(String(a.chatId ?? '')),
}
