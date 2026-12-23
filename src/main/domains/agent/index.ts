/**
 * @description Agent 域出口门面：跨域消费只经此处，不得深入内部模块。
 */

export { commands } from './commands'
export { createChatSession, getChatSession, renameChatSession, setAutomaticChatTitle } from './repos/chat'
export { chatMessages, chatRecoveryMarkers, chatSessions, openChatsConn } from './repos/chatsDb'
export { AgentService } from './service'
export type { AgentInfo, AgentTestResult, AgentUpdate, AnnotateResolve } from './types'
export type { CanvasSource, ChatDataSources, FigureImageSource, FormulaSource } from './types'
