import type usePdfDoc from '@renderer/features/pdf/hooks/usePdfDoc'
import type React from 'react'
import { applyChatAttachOp, waitForChatAttachments } from '@renderer/features/agent/lib/attachOps'
import { collectAnchoredPages } from '@renderer/features/agent/lib/pdfText'
import { type ChatSnapshot, defaultAgentIdOf, useAgentStore } from '@renderer/features/agent/store'
import { startPanelResize, usePanelCollapse } from '@renderer/features/pdf/lib/panelFx'
import { type PdfDocClient } from '@renderer/features/pdf/pdfWorker/pdfClient'
import { listen } from '@renderer/lib/ipc'
import { logger } from '@renderer/lib/logger'
import { useCallback, useEffect, useRef, useState } from 'react'
import toast from 'react-hot-toast'

const initializingAgentDocs = new Set<string>()

/**
 * @description 同步聊天窗口停靠状态并管理当前文档的会话和右侧面板。
 */
export function usePdfAgent(docKey: string, docInfo: ReturnType<typeof usePdfDoc>['docInfo'], client: PdfDocClient | null) {
  const [rightPanelTab, setRightPanelTab] = useState<'agent' | 'formula'>(
    'agent',
  )
  const rightPanelTabRef = useRef(rightPanelTab)
  rightPanelTabRef.current = rightPanelTab
  // agent 批注面板：开关状态（会话级 store）+ 事件桥；会话历史持久化于 chats.sqlite（chatId 键）
  const agentPanelOpen = useAgentStore(s => s.panelOpen)
  const setAgentPanelOpen = useAgentStore(s => s.setPanelOpen)
  const agentUndocked = useAgentStore(s => !!s.undockedDocs[docKey])
  const agentChatId = useAgentStore(s => s.activeByDoc[docKey]) ?? null
  // 弹出态校准：本 view（重载/切换标签后）向主进程核对聊天是否弹在独立窗
  useEffect(() => {
    if (!docKey)
      return
    window.api
      .agentChatState(docKey)
      .then(r => useAgentStore.getState().setUndocked(docKey, r.undocked))
      .catch(e =>
        logger().warn(
          '[agent-chat] 状态校准失败:',
          e instanceof Error
            ? e.message
            : String(e),
        ),
      )
  }, [docKey])

  // 收回完成：独立窗快照写回 + 面板恢复展开
  useEffect(() => {
    if (!docKey)
      return
    const un = listen(
      'agent-chat-return',
      (e) => {
        if (e.payload?.docKey !== docKey)
          return
        const snapshot = e.payload.snapshot as ChatSnapshot
        const st = useAgentStore.getState()
        st.importSnapshot(docKey, snapshot)
        if (snapshot.conv.chatId) {
          void st.refreshSessionState(snapshot.conv.chatId, snapshot.pages)
        }
        st.setUndocked(docKey, false)
        if (e.payload.openPanel) {
          st.setPanelOpen(true)
          setRightPanelTab('agent')
        }
        else if (rightPanelTabRef.current === 'agent') {
          st.setPanelOpen(false)
        }
      },
    )
    const unClosed = listen('agent-chat-closed', (e) => {
      if (e.payload.docKey !== docKey)
        return
      useAgentStore.getState().setUndocked(docKey, false)
      if (e.payload.interrupted)
        toast.error('Agent 独立窗已失效，未回传的内容可能丢失')
    })
    const unAttach = listen('chat-attach-deliver', (e) => {
      if (e.payload.docKey === docKey)
        applyChatAttachOp(docKey, e.payload.op, { paperId: docInfo.paperId, fileName: docInfo.fileName })
    })
    return () => {
      un()
      unClosed()
      unAttach()
    }
  }, [docKey, docInfo.paperId, docInfo.fileName])

  // 弹出为独立聊天窗：全文锚点页文本随快照迁移；面板收起（会话流由独立窗承载，事件广播双端同享）。
  // 失败（锚点提取/主进程侧）恢复面板展开并报错，不静默悬在「收起但没弹出」的中间态
  const undockChat = useCallback(async () => {
    try {
      const st0 = useAgentStore.getState()
      if (!agentChatId || !st0.convs[agentChatId]) {
        toast.error('还没有可弹出的会话')
        return
      }
      const pages = client
        ? await collectAnchoredPages(client)
        : []
      await waitForChatAttachments(docKey)
      const snapshot = useAgentStore.getState().exportSnapshot(docKey, pages)
      if (!snapshot) {
        toast.error('还没有可弹出的会话')
        return
      }
      await window.api.agentChatUndock({
        docKey,
        title: docInfo.fileName.replace(/\.[^.]+$/, ''),
        snapshot,
      })
      const st = useAgentStore.getState()
      st.setUndocked(docKey, true)
      st.setPanelOpen(false)
    }
    catch (e) {
      toast.error(`弹出聊天窗失败：${String((e as Error)?.message ?? e)}`)
      useAgentStore.getState().setPanelOpen(true)
    }
  }, [
    agentChatId,
    client,
    docKey,
    docInfo.fileName,
  ])

  // agent 面板回调（稳定引用配合 AgentPanel 的 React.memo：几何状态更新不再波及聊天面板）
  const collectPages = useCallback(
    () => (client
      ? collectAnchoredPages(client)
      : Promise.resolve([])),
    [client],
  )
  const onAgentUndock = useCallback(() => void undockChat(), [undockChat])

  // 面板展开即恢复/建立会话：优先激活本论文最近一条库内会话（能力协商恢复原生上下文），
  // 无会话时按默认 agent 新建。client 未就绪不动作——空 pages 的会话会让全文锚点链路整体失效且无补取路径
  useEffect(() => {
    if (
      !agentPanelOpen
      || rightPanelTab !== 'agent'
      || agentUndocked
      || !client
      || initializingAgentDocs.has(docKey)
    ) {
      return
    }
    initializingAgentDocs.add(docKey)
    void (async () => {
      try {
        const st = useAgentStore.getState()
        if (!st.agentsLoaded)
          await st.loadAgents()
        const cur = useAgentStore.getState()
        const active = cur.activeByDoc[docKey]
        const conv = active ? cur.convs[active] : undefined
        if (conv && (conv.opened || conv.connecting || conv.connectError))
          return
        if (active) {
          await cur.selectSession(docKey, active, { pagesProvider: collectPages })
          return
        }

        const row = await window.api.chatSessionEnsure(
          docInfo.paperId,
          docInfo.fileName,
          defaultAgentIdOf(cur) ?? undefined,
        )
        const latest = useAgentStore.getState()
        if (row && !latest.activeByDoc[docKey])
          await latest.selectSession(docKey, row.id, { pagesProvider: collectPages })
      }
      catch (e) {
        const message = e instanceof Error
          ? e.message
          : String(e)
        toast.error(`会话初始化失败：${message}`)
      }
      finally {
        initializingAgentDocs.delete(docKey)
      }
    })()
  }, [
    agentPanelOpen,
    rightPanelTab,
    agentUndocked,
    agentChatId,
    docKey,
    docInfo.paperId,
    docInfo.fileName,
    client,
    collectPages,
  ])

  const agentPanelRef = useRef<HTMLDivElement>(null)
  // agent 面板手动调宽（拖左缘）：与左侧栏同模式——直接写 style.width 不走 gsap，期间冻结 gsap 动画
  const [agentW, setAgentW] = useState(340)
  const agentWRef = useRef(340)
  agentWRef.current = agentW
  const agentResizingRef = useRef(false)
  usePanelCollapse(agentPanelRef, agentPanelOpen, agentWRef)

  /**
   * 拖拽 agent 面板左缘调宽：面板贴右缘，向左拖变宽；期间直接写 style.width，松手不改 PDF fit。
   *  @remarks pointer capture 把 move/up 定向到把手元素本身，拖出窗口/元素销毁都不留全局监听。
   */
  const startAgentResize = (ev: React.PointerEvent) => {
    startPanelResize(ev, {
      resizeRef: agentResizingRef,
      widthRef: agentWRef,
      setWidth: setAgentW,
      el: agentPanelRef,
      min: 260,
      max: 520,
      dir: -1,
    })
  }

  return {
    rightPanelTab,
    setRightPanelTab,
    agentPanelOpen,
    setAgentPanelOpen,
    agentUndocked,
    agentChatId,
    collectPages,
    onAgentUndock,
    agentPanelRef,
    agentW,
    startAgentResize,
  }
}
