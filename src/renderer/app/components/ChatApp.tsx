import type { CSSProperties } from 'react'
import type { ChatAttachOp } from '../../features/agent/lib/attachOps'
import type { ChatSnapshot } from '../../features/agent/store/index'
import { PanelRightClose } from 'lucide-react'
// agent 独立聊天窗：停靠面板的弹出承载（frameless 自绘窗控）。
// 会话快照由本窗挂载时经 IPC 拉取（agentChatSnapshotGet，写入本窗 store 的 chatId 键），流式事件全窗口广播；
// 收回走主进程请求链（agent-chat-dock-request → 本窗出快照 → agent-chat-return）。
import { useEffect, useMemo, useRef, useState } from 'react'
import { Button } from '@/components/ui/Button'
import { listen } from '@/lib/ipc'
import { logger } from '@/lib/logger'
import AgentPanel from '../../features/agent/components/AgentPanel'
import { useAgentUpdates } from '../../features/agent/hooks/useAgentBridge'
import { applyChatAttachOp } from '../../features/agent/lib/attachOps'
import { useAgentStore } from '../../features/agent/store/index'
import WindowControls from './WindowControls'

/**
 * @description doc URL 参数解析：paperId::fileName（与阅读窗 usePdfDoc 的 docInfoOf 同形）。
 */
function docInfoOf(): { paperId: string, fileName: string } {
  const q = new URLSearchParams(window.location.search).get('doc') ?? ''
  const i = q.indexOf('::')
  return i > 0
    ? {
        paperId: q.slice(0, i),
        fileName: q.slice(i + 2),
      }
    : { paperId: '', fileName: '' }
}

export default function ChatApp() {
  const docInfo = useMemo(docInfoOf, [])
  const docKey = docInfo.paperId
    ? `${docInfo.paperId}::${docInfo.fileName}`
    : ''
  const chatId = useAgentStore(s => s.activeByDoc[docKey]) ?? null
  /** 收回时随快照一起回传的全文锚点页文本（本窗新开会话的 pages 来源） */
  const [pages, setPages] = useState<string[]>([])
  useAgentUpdates()

  // 接收迁移快照（挂载即拉取，无订阅时序竞态）：写入本窗 store（msgs id 重映射防跨窗撞号；激活映射随快照落到本窗 activeByDoc）
  useEffect(() => {
    if (!docKey)
      return
    void window.api
      .agentChatSnapshotGet(docKey)
      .then((snap) => {
        if (!snap)
          return
        const s = snap as ChatSnapshot
        useAgentStore.getState().importSnapshot(docKey, s)
        setPages(s.pages ?? [])
        if (s.conv.chatId)
          void useAgentStore.getState().refreshSessionState(s.conv.chatId, s.pages ?? [])
      })
      .catch(e => logger().error('聊天快照拉取失败', e))
  }, [docKey])

  // 收回请求（标题栏按钮 / 停靠面板开关同走此链）：本窗出快照交主进程转发阅读窗
  const dockBackRef = useRef<() => void>(() => {})
  dockBackRef.current = () => {
    // 快照尚未接管完成时忽略（避免空快照覆盖阅读窗侧的消息流）
    const st = useAgentStore.getState()
    const active = st.activeByDoc[docKey]
    if (!active || !st.convs[active])
      return
    const snapshot = st.exportSnapshot(docKey, pages)
    if (snapshot)
      void window.api.agentChatReturn({ docKey, snapshot })
  }
  useEffect(() => {
    if (!docKey)
      return
    const un = listen<{ docKey: string }>('agent-chat-dock-request', (e) => {
      if (!e.payload || e.payload.docKey !== docKey)
        return
      dockBackRef.current()
    })
    return un
  }, [docKey])

  // 「添加到聊天」op 投影：阅读窗生产端经主进程路由到此（undocked 权威窗），就地应用到本窗 store
  useEffect(() => {
    if (!docKey)
      return
    const un = listen<{ docKey: string, op: unknown }>('chat-attach-deliver', (e) => {
      if (!e.payload || e.payload.docKey !== docKey)
        return
      applyChatAttachOp(docKey, e.payload.op as ChatAttachOp, docInfo)
    })
    // 监听器已挂载：通知主进程补发未就绪期间暂存的 op
    window.api.emit('chat-attach-ready', { docKey })
    return un
  }, [docKey, docInfo])

  if (!docKey) {
    return <div className="flex h-screen items-center justify-center bg-win text-base text-faint">缺少文档参数</div>
  }

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-win text-text">
      {/* 标题栏：可拖拽移动（自绘窗控区禁拖） */}
      <div
        className="flex h-10 flex-none items-center gap-1 border-b border-hairline bg-panel pl-3"
        style={{ WebkitAppRegion: 'drag' } as CSSProperties}
      >
        <span className="truncate text-sm text-muted" title={docInfo.fileName}>
          {docInfo.fileName.replace(/\.[^.]+$/, '')}
        </span>
        <div className="ml-auto flex flex-none items-center" style={{ WebkitAppRegion: 'no-drag' } as CSSProperties}>
          <Button
            variant="ghost"
            type="button"
            title="收回停靠面板"
            aria-label="收回停靠面板"
            className="flex h-10 w-9 cursor-pointer items-center justify-center text-muted transition-colors hover:bg-hover hover:text-text"
            onClick={() => void window.api.agentChatDock(docKey)}
          >
            <PanelRightClose size={14} />
          </Button>
          <WindowControls />
        </div>
      </div>
      <div className="min-h-0 flex-1">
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
              <div className="flex h-full items-center justify-center text-base text-faint">正在接管会话…</div>
            )}
      </div>
    </div>
  )
}
