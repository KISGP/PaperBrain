import type { AgentModeState, AgentPermissionRequest } from '@shared/types'
// 全局聊天的事件桥：订阅 agent-update 流并按 ACP sessionId 路由进 chat store。
// 挂载在主窗根部（App.tsx）：聊天视图隐藏时生成不中断，终态照常落库。
import { useEffect } from 'react'
import { useChatStore } from '../store/chat'

/**
 * @description 订阅 agent-update（主进程已全窗广播，主窗直接消费；无匹配会话的事件忽略）。
 */
export function useChatBridge(): void {
  useEffect(() => {
    const unUpdate = window.api.on('agent-update', ({ payload }) => {
      const u = payload as {
        sessionId?: string
        kind?: string
        text?: string
        title?: string
        status?: string
        toolCallId?: string
        output?: { type: string, text?: string, data?: string, mimeType?: string }[]
        stopReason?: string
        message?: string
        modes?: AgentModeState | null
        configOptions?: unknown[]
      }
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
          store.toolNote(u.sessionId, String(u.title ?? ''), String(u.status ?? ''), u.toolCallId, u.output as never)
          break
        case 'mode':
          store.updateModes(u.sessionId, u.modes ?? null)
          break
        case 'config':
          store.updateConfigOptions(u.sessionId, u.configOptions ?? [])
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
        useChatStore.getState().addPermissionRequest(payload as AgentPermissionRequest)
    })
    const unResolved = window.api.on('agent-permission-resolved', ({ payload }) => {
      const result = payload as { sessionId?: string, requestId?: string } | undefined
      if (result?.sessionId && result.requestId) {
        useChatStore.getState().removePermissionRequest(result.sessionId, result.requestId)
      }
    })
    return () => {
      unPermission()
      unResolved()
      unUpdate()
    }
  }, [])
}
