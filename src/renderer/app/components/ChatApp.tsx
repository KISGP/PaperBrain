/**
 * @description agent 独立聊天窗：停靠面板的弹出承载（frameless 自绘窗控）。
 * 会话快照由本窗挂载时经 IPC 拉取（agentChatSnapshotGet，写入本窗 store 的 chatId 键），流式事件全窗口广播；
 * 收回走主进程请求链（agent-chat-dock-request → 本窗出快照 → agent-chat-return）。
 */

import ThemeToggleButton from '@renderer/app/components/ThemeToggleButton'
import WindowControls from '@renderer/app/components/WindowControls'
import { Button } from '@renderer/components/ui/Button'
import ButtonGroup from '@renderer/components/ui/ButtonGroup'
import AgentPanel from '@renderer/features/agent/components/AgentPanel'
import { useAgentUpdates } from '@renderer/features/agent/hooks/useAgentBridge'
import { applyChatAttachOp, waitForChatAttachments } from '@renderer/features/agent/lib/attachOps'
import { type ChatSnapshot, useAgentStore } from '@renderer/features/agent/store'
import { cn } from '@renderer/lib/cn'
import { listen } from '@renderer/lib/ipc'
import { logger } from '@renderer/lib/logger'
import { ChatApp as skin } from '@renderer/themes/parts/app'
import Surface from '@renderer/themes/Surface'
import { docInfoOf, paperDocKey } from '@shared/docKey'
import { PanelRightClose } from 'lucide-react'
import { type CSSProperties, useEffect, useMemo, useRef, useState } from 'react'

export default function ChatApp() {
  const docInfo = useMemo(() => docInfoOf(window.location.search), [])
  const docKey = docInfo.paperId
    ? paperDocKey(docInfo.paperId, docInfo.fileName)
    : ''
  const chatId = useAgentStore(s => s.activeByDoc[docKey]) ?? null
  /** 收回时随快照一起回传的全文锚点页文本（本窗新开会话的 pages 来源） */
  const [pages, setPages] = useState<string[]>([])
  const [loaded, setLoaded] = useState(false)
  const [loadAttempt, setLoadAttempt] = useState(0)
  const [loadError, setLoadError] = useState(false)
  const [returning, setReturning] = useState(false)
  const [returnError, setReturnError] = useState(false)
  useAgentUpdates()

  // 接收迁移快照（挂载即拉取，无订阅时序竞态）：写入本窗 store（msgs id 重映射防跨窗撞号；激活映射随快照落到本窗 activeByDoc）
  useEffect(() => {
    if (!docKey)
      return
    let live = true
    void window.api
      .agentChatSnapshotGet(docKey)
      .then((snap) => {
        if (!live)
          return
        if (!snap) {
          setLoadError(true)
          return
        }
        const s = snap as ChatSnapshot
        useAgentStore.getState().importSnapshot(docKey, s)
        setPages(s.pages ?? [])
        setLoadError(false)
        if (s.conv.chatId)
          void useAgentStore.getState().refreshSessionState(s.conv.chatId, s.pages ?? [])
      })
      .catch((e) => {
        logger().error('聊天快照拉取失败', e)
        if (live)
          setLoadError(true)
      })
      .finally(() => {
        if (live)
          setLoaded(true)
      })
    return () => {
      live = false
    }
  }, [docKey, loadAttempt])

  // 收回请求（标题栏按钮 / 停靠面板开关同走此链）：本窗出快照交主进程转发阅读窗
  const returningRef = useRef<string | null>(null)
  const dockBackRef = useRef<(id: string) => void>(() => {})
  dockBackRef.current = (id) => {
    if (returningRef.current)
      return
    returningRef.current = id
    setReturning(true)
    setReturnError(false)
    void (async () => {
      try {
        await waitForChatAttachments(docKey)
        if (returningRef.current !== id)
          return
        const snapshot = useAgentStore.getState().exportSnapshot(docKey, pages)
        if (!snapshot)
          throw new Error('会话尚未就绪')
        await window.api.agentChatReturn({ docKey, id, snapshot })
      }
      catch (error) {
        logger().error('收回聊天快照失败', error)
        if (returningRef.current !== id)
          return
        try {
          await window.api.agentChatReturnFailed(docKey, id)
        }
        catch (abortError) {
          logger().error('恢复聊天事件投递失败', abortError)
          returningRef.current = null
          setReturning(false)
          setReturnError(true)
        }
      }
    })()
  }
  useEffect(() => {
    if (!docKey)
      return
    const un = listen('agent-chat-dock-request', (e) => {
      if (e.payload?.docKey !== docKey)
        return
      dockBackRef.current(e.payload.id)
    })
    const unFailed = listen('agent-chat-dock-failed', (e) => {
      if (e.payload.docKey !== docKey || (returningRef.current && e.payload.id !== returningRef.current))
        return
      returningRef.current = null
      setReturning(false)
      setReturnError(true)
    })
    return () => {
      un()
      unFailed()
    }
  }, [docKey])

  // 「添加到聊天」op 投影：阅读窗生产端经主进程路由到此（undocked 权威窗），就地应用到本窗 store
  useEffect(() => {
    if (!docKey)
      return
    const un = listen('chat-attach-deliver', (e) => {
      if (e.payload?.docKey !== docKey)
        return
      applyChatAttachOp(docKey, e.payload.op, docInfo)
    })
    return un
  }, [docKey, docInfo])

  // 快照接管和事件监听均完成后才能接受收回请求。
  useEffect(() => {
    if (docKey && loaded)
      window.api.emit('chat-attach-ready', { docKey })
  }, [docKey, loaded])

  if (!docKey) {
    return <div className={cn('flex h-screen items-center justify-center', skin.divBgWin)}>缺少文档参数</div>
  }

  return (
    <div className={cn('flex h-screen flex-col overflow-hidden', skin.divBgWin2)}>
      {/* 标题栏：可拖拽移动（自绘窗控区禁拖） */}
      <div
        className={cn('workspace-bar flex flex-none items-center', skin.workspaceBar)}
        style={{ WebkitAppRegion: 'drag' } as CSSProperties}
      >
        <span className={skin.secondary} title={docInfo.fileName}>
          {docInfo.fileName.replace(/\.[^.]+$/, '')}
        </span>
        <div className={cn('agent-window-actions flex flex-none items-center', skin.container)} style={{ WebkitAppRegion: 'no-drag' } as CSSProperties}>
          <ButtonGroup size="sm" aria-label="主题与停靠" backdrop>
            <ThemeToggleButton />
            <Button
              variant="ghost"
              type="button"
              title="收回停靠面板"
              aria-label="收回停靠面板"
              className={cn('group-icon cursor-pointer', skin.secondary2)}
              onClick={() => {
                void window.api.agentChatDock(docKey).catch((error) => {
                  logger().error('请求收回聊天窗失败', error)
                  setReturnError(true)
                })
              }}
            >
              <PanelRightClose size={14} />
            </Button>
          </ButtonGroup>
          <WindowControls backdrop />
        </div>
      </div>
      {returnError && (
        <div role="alert" className={skin.panel}>聊天回传失败，请重试收回。</div>
      )}
      {loadError && (
        <div role="alert" className={cn('flex items-center', skin.panel2)}>
          聊天快照加载失败。
          <Button variant="ghost" type="button" onClick={() => setLoadAttempt(n => n + 1)}>重试</Button>
        </div>
      )}
      <div className="agent-window-content relative min-h-0 flex-1" inert={returning}>
        <Surface variant="panel" />
        {chatId
          ? (
              <AgentPanel
                chatId={chatId}
                paperId={docInfo.paperId}
                fileName={docInfo.fileName}
                pagesProvider={() => Promise.resolve(pages)}
              />
            )
          : (
              <div className={cn('flex h-full items-center justify-center', skin.hint)}>正在接管会话…</div>
            )}
      </div>
    </div>
  )
}
