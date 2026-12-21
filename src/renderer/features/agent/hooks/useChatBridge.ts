/**
 * @description 全局聊天的事件桥：订阅 agent-update 流并按 ACP sessionId 路由进 chat store。
 * 挂载在主窗根部（App.tsx）：聊天视图隐藏时生成不中断，终态照常落库。
 */

import { useChatStore } from '@renderer/features/agent/store/chat'
import { useIpcEvents } from '@renderer/hooks/useIpcEvents'

/**
 * @description 消费主进程定向投递的全局聊天更新，忽略未匹配的会话。
 */
export function useChatBridge(): void {
  useIpcEvents(() => {
    const unUpdate = window.api.on('agent-update', ({ payload: u }) => {
      if (!u?.sessionId)
        return
      const store = useChatStore.getState()
      switch (u.kind) {
        case 'chunk':
          store.appendChunk(u.sessionId, String(u.text ?? ''))
          break
        case 'system':
          store.systemNote(u.sessionId, String(u.text ?? ''))
          break
        case 'thought':
          store.appendThought(u.sessionId, String(u.text ?? ''))
          break
        case 'tool':
          store.toolNote(u.sessionId, String(u.title ?? ''), String(u.status ?? ''), u.toolCallId, u.output)
          break
        case 'mode':
          store.updateModes(u.sessionId, u.modes ?? null)
          break
        case 'config':
          store.updateConfigOptions(u.sessionId, u.configOptions ?? [])
          break
        case 'usage':
          if (u.contextUsage)
            store.updateContextUsage(u.sessionId, u.contextUsage)
          break
        case 'done':
          store.finish(u.sessionId, u.stopReason)
          break
        case 'error':
          store.fail(u.sessionId, String(u.message ?? '生成失败'))
          break
        default:
          break
      }
    })
    const unPermission = window.api.on('agent-permission-request', ({ payload }) => {
      if (payload)
        useChatStore.getState().addPermissionRequest(payload)
    })
    const unResolved = window.api.on('agent-permission-resolved', ({ payload: result }) => {
      if (result?.sessionId && result.requestId) {
        useChatStore.getState().removePermissionRequest(result.sessionId, result.requestId)
      }
    })
    const unTitle = window.api.on('chat-session-title-changed', ({ payload: row }) => {
      if (!row || row.paperId != null)
        return
      const store = useChatStore.getState()
      useChatStore.setState({
        sessions: store.sessions.map(s => s.id === row.id
          ? row
          : s),
      })
    })
    return [
      unUpdate,
      unPermission,
      unResolved,
      unTitle,
    ]
  })
}
