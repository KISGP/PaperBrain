/**
 * @description 全局 Agent 聊天页：左侧常驻会话栏（折叠态存 pb:chatSidebarOpen）+ 右侧消息区与输入区。
 * 会话绑定 Agent（固定不可切换）；同一时刻全局仅一个会话生成（单飞，其余会话输入禁用并可跳转/停止）。
 */

import { TitlebarControlsSlot } from '@renderer/app/components/TitlebarControls'
import { useApp } from '@renderer/app/hooks/useApp'
import BrandIcon from '@renderer/components/ui/BrandIcon'
import { Button } from '@renderer/components/ui/Button'
import { Input } from '@renderer/components/ui/Input'
import { AgentIdentity } from '@renderer/features/agent/components/ai/agent-selector'
import { ChatInputCard } from '@renderer/features/agent/components/ai/chat-input-card'
import {
  MessageScroller,
  MessageScrollerButton,
  MessageScrollerContent,
  MessageScrollerProvider,
  MessageScrollerViewport,
} from '@renderer/features/agent/components/ai/message-scroller'
import { PermissionPrompt } from '@renderer/features/agent/components/ai/permission-prompt'
import { RecoveryMarker } from '@renderer/features/agent/components/ai/recovery-marker'
import { ChatMessages } from '@renderer/features/agent/components/ChatMessages'
import { setModelOptionPreservingReasoning } from '@renderer/features/agent/lib/modelOptions'
import { type ChatAttachDraft } from '@renderer/features/agent/store'
import { type ChatCardItem, useChatStore } from '@renderer/features/agent/store/chat'
import { hasMissingLegacyImages } from '@renderer/features/agent/store/chatRows'
import { agentIconOf } from '@renderer/lib/agentIcons'
import { cn } from '@renderer/lib/cn'
import { isImeComposing } from '@renderer/lib/imeGuard'
import {
  Bot,
  Eye,
  Loader,
  MessagesSquare,
  PanelLeftClose,
  PanelLeftOpen,
  Pencil,
  Plus,
  Square,
  Trash2,
} from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import toast from 'react-hot-toast'
import { useShallow } from 'zustand/react/shallow'

const ICON_BTN
  = 'flex h-7 w-7 cursor-pointer items-center justify-center rounded-md text-muted transition-colors hover:bg-hover hover:text-text disabled:cursor-default disabled:opacity-40 [-webkit-app-region:no-drag]'

/**
 * @description 会话列表可用条目（available 且未被设置停用）。
 */
interface AgentEntry { id: string, name: string, available: boolean, enabled: boolean }

/**
 * @description 会话栏单行：标题（内联改名）+ 悬停动作（改名/两段式删除）。
 */
function SessionRow({
  title,
  active,
  editing,
  editName,
  confirming,
  onSelect,
  onStartRename,
  onEditNameChange,
  onCommitRename,
  onCancelRename,
  onRequestDelete,
}: {
  title: string
  active: boolean
  editing: boolean
  editName: string
  confirming: boolean
  onSelect: () => void
  onStartRename: () => void
  onEditNameChange: (v: string) => void
  onCommitRename: () => void
  onCancelRename: () => void
  onRequestDelete: () => void
  onConfirmDelete: () => void
}) {
  return (
    <div
      className={
        `group flex h-8 w-full cursor-pointer items-center rounded-md px-2 text-base transition-colors ${
          active ? 'bg-selected text-text' : 'text-muted hover:bg-hover hover:text-text'}`
      }
      onClick={editing ? undefined : onSelect}
      title={title}
    >
      {editing
        ? (
            <Input
              autoFocus
              size="bare"
              value={editName}
              onChange={e => onEditNameChange(e.target.value)}
              onClick={e => e.stopPropagation()}
              onBlur={onCommitRename}
              onKeyDown={(e) => {
                if (isImeComposing(e))
                  return
                if (e.key === 'Enter')
                  onCommitRename()
                if (e.key === 'Escape')
                  onCancelRename()
              }}
              className="min-w-0 flex-1 px-0"
            />
          )
        : (
            <>
              <span className="min-w-0 flex-1 truncate">{title}</span>
              <span className="ml-1 hidden flex-none items-center gap-0.5 group-hover:flex">
                <Button
                  variant="ghost"
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation()
                    onStartRename()
                  }}
                  className={cn(ICON_BTN, ' size-6')}
                  title="重命名"
                >
                  <Pencil size={12} />
                </Button>
                <Button
                  variant="ghost"
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation()
                    onRequestDelete()
                  }}
                  className={cn(ICON_BTN, 'size-6', confirming ? 'text-danger-text' : 'hover:text-danger-text')}
                  title={confirming ? '确认删除' : '删除会话'}
                >
                  <Trash2 size={12} />
                </Button>
              </span>
              {confirming && (
                <span className="ml-1 flex-none rounded bg-danger/10 px-1 py-0.5 text-2xs text-danger-text">确认</span>
              )}
            </>
          )}
    </div>
  )
}

/**
 * @description 新建会话的 agent 选择菜单（默认项 = 清单顺序中第一个可用且启用的 agent）。
 * @param iconOnly true 时收起为纯图标按钮（会话栏窄条形态）。
 */
function NewSessionMenu({
  agents,
  iconOnly,
  onCreate,
}: {
  agents: AgentEntry[]
  iconOnly: boolean
  onCreate: (agentId: string) => void
}) {
  const [open, setOpen] = useState(false)
  useEffect(() => {
    if (!open)
      return
    const onDown = (e: MouseEvent) => {
      if (!(e.target as HTMLElement).closest('[data-chat-new-menu]'))
        setOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [open])
  const usable = agents.filter(a => a.available && a.enabled)
  return (
    <div data-chat-new-menu className="relative [-webkit-app-region:no-drag]">
      <Button
        variant="ghost"
        type="button"
        onClick={() => setOpen(v => !v)}
        disabled={usable.length === 0}
        className={iconOnly
          ? ICON_BTN
          : 'flex cursor-pointer items-center gap-1 rounded-md px-1.5 py-1 text-sm text-muted transition-colors hover:bg-hover hover:text-text disabled:cursor-default disabled:opacity-40'}
        title="新建会话"
      >
        <Plus size={iconOnly ? 15 : 14} />
      </Button>
      {open && (
        <div
          className={cn(
            'absolute top-full z-30 mt-1 w-52 rounded-lg border border-panel-border bg-panel py-1 shadow-lg',
            // 收起态窄条内左锚右弹（菜单完全落在页面内）；展开态右锚左弹进侧栏自身宽度
            iconOnly ? 'left-0' : 'right-0',
          )}
        >
          {usable.map((a, i) => {
            const ic = agentIconOf(a.id)
            return (
              <Button
                variant="ghost"
                key={a.id}
                type="button"
                onClick={() => {
                  setOpen(false)
                  onCreate(a.id)
                }}
                className="flex w-full cursor-pointer items-center gap-2 px-2.5 py-1.5 text-left text-sm text-muted transition-colors hover:bg-hover hover:text-text"
              >
                {ic
                  ? <BrandIcon source={ic} className="size-4 flex-none" />
                  : <Bot size={14} className="flex-none text-muted" />}
                <span className="min-w-0 flex-1 truncate">{a.name}</span>
                {i === 0 && <span className="flex-none text-2xs text-faint">默认</span>}
              </Button>
            )
          })}
        </div>
      )}
    </div>
  )
}

/**
 * @description 消息流容器：Message Scroller（自动贴底 + 回底按钮）；内容列与输入卡同宽（720px 居中同轴）。
 */
function ConversationHost({ children }: { children: React.ReactNode }) {
  return (
    <MessageScrollerProvider>
      <MessageScroller className="min-h-0 flex-1">
        <MessageScrollerViewport>
          <MessageScrollerContent className="px-4 py-3">
            <div className="mx-auto flex w-full max-w-180 flex-col gap-3">{children}</div>
          </MessageScrollerContent>
        </MessageScrollerViewport>
        <MessageScrollerButton />
      </MessageScroller>
    </MessageScrollerProvider>
  )
}

function readImageFile(file: File): Promise<{ data: string, mimeType: string }> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(reader.error ?? new Error('图片读取失败'))
    reader.onload = () => {
      if (typeof reader.result !== 'string') {
        reject(new Error('图片读取失败'))
        return
      }
      const comma = reader.result.indexOf(',')
      if (comma < 0) {
        reject(new Error('图片数据格式无效'))
        return
      }
      resolve({
        data: reader.result.slice(comma + 1),
        mimeType: file.type,
      })
    }
    reader.readAsDataURL(file)
  })
}

/**
 * @description 全局 Agent 聊天页（主窗视图；离页时落库脏会话并弃置空闲会话的内存映射）。
 */
export default function ChatPage() {
  const { setSelId, setView, settings } = useApp()
  const sessions = useChatStore(s => s.sessions)
  const sessionsLoaded = useChatStore(s => s.sessionsLoaded)
  const activeId = useChatStore(s => s.activeId)
  // 流式文本由消息区独立订阅，页面只关心空态切换和输入区状态。
  const conv = useChatStore(useShallow((s) => {
    const current = s.activeId ? s.convs[s.activeId] : undefined
    if (!current)
      return undefined
    return {
      empty: current.msgs.length === 0,
      busy: current.busy,
      agentId: current.agentId,
      configOptions: current.configOptions,
      modes: current.modes,
      contextUsage: current.contextUsage,
      connecting: current.connecting,
      connectError: current.connectError,
      contextRebuilt: current.contextRebuilt,
      contextSeedPending: current.contextSeedPending,
      missingLegacyImages: hasMissingLegacyImages(current.msgs),
      permission: current.permissionRequests[0],
    }
  }))
  const openedId = useChatStore(s => s.activeId == null
    ? s.sessions.find(session => s.convs[session.id]?.opened)?.id
    : undefined)
  const generatingId = useChatStore(s => s.generatingId)
  const sidebarOpen = useChatStore(s => s.sidebarOpen)

  const [agents, setAgents] = useState<AgentEntry[]>([])
  const [input, setInput] = useState('')
  const [imageDrafts, setImageDrafts] = useState<ChatAttachDraft[]>([])
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editName, setEditName] = useState('')
  const [pendingDeleteId, setPendingDeleteId] = useState<string | null>(null)
  const confirmTimerRef = useRef<number | null>(null)
  /** 宽度过渡进行中标记：期间临时裁切 aside 溢出，静止关闭以保证新建会话下拉可弹出 */
  const [clipping, setClipping] = useState(false)
  const [previousSidebarOpen, setPreviousSidebarOpen] = useState(sidebarOpen)
  if (previousSidebarOpen !== sidebarOpen) {
    setPreviousSidebarOpen(sidebarOpen)
    setClipping(true)
  }
  const [previousActiveId, setPreviousActiveId] = useState(activeId)
  if (previousActiveId !== activeId) {
    setPreviousActiveId(activeId)
    setImageDrafts([])
  }

  // 会话清单 + agent 可用清单：主窗挂载自取（阅读窗 agent store 不跨窗复用）
  useEffect(() => {
    void useChatStore.getState().loadSessions()
    void window.api
      .agentList()
      .then(async (list) => {
        const conf = (await window.api.getConfig()) as { agentConfig?: Record<string, { enabled?: boolean }> }
        setAgents(
          list.map(a => ({
            id: a.id,
            name: a.name,
            available: a.available && !a.broken,
            enabled: conf.agentConfig?.[a.id]?.enabled ?? true,
          })),
        )
      })
      .catch(() => setAgents([]))
  }, [])

  // 内存中已打开的会话：回页直接恢复选中（不触发 ACP 重建）
  useEffect(() => {
    if (sessionsLoaded && openedId)
      void useChatStore.getState().selectSession(openedId)
  }, [sessionsLoaded, openedId])

  // 离开聊天页：脏会话落库 + 空闲会话弃置（生成中的保持注册，事件继续回填落库）
  useEffect(() => {
    return () => {
      void useChatStore.getState().suspendIdle()
    }
  }, [])

  useEffect(
    () => () => {
      if (confirmTimerRef.current != null)
        window.clearTimeout(confirmTimerRef.current)
    },
    [],
  )

  // 宽度过渡期间临时裁切（固定宽内容层会超出窄容器）；静止不裁切，新建会话下拉可自由弹出
  useEffect(() => {
    if (!clipping)
      return
    const t = window.setTimeout(setClipping, 170, false)
    return () => window.clearTimeout(t)
  }, [clipping, sidebarOpen])

  const session = activeId != null
    ? sessions.find(s => s.id === activeId)
    : undefined
  const busy = conv?.busy ?? false
  const modelOption = (conv?.configOptions ?? []).find(c => c.category === 'model')
  const reasoningOption = (conv?.configOptions ?? []).find(c => c.category === 'thought_level')
  const modeOption = (conv?.configOptions ?? []).find(c => c.category === 'mode')
  const permissionRequest = conv?.permission
  const generatingElsewhere = generatingId != null && generatingId !== activeId
  const generatingSession = generatingId != null
    ? sessions.find(s => s.id === generatingId)
    : undefined

  const handleAddImages = useCallback((files: File[]) => {
    const images = files.filter((file) => {
      if (!file.type.startsWith('image/')) {
        toast.error('目前只支持图片附件')
        return false
      }
      if (file.size > 20 * 1024 * 1024) {
        toast.error(`图片不能超过 20 MB：${file.name}`)
        return false
      }
      return true
    })
    for (const file of images) {
      const id = crypto.randomUUID()
      setImageDrafts(current => [
        ...current,
        {
          id,
          kind: 'image',
          label: `图片 · ${file.name}`,
          status: 'loading',
        },
      ])
      void readImageFile(file)
        .then((image) => {
          setImageDrafts(current => current.map(draft => draft.id === id
            ? { ...draft, image, status: 'ready' }
            : draft))
        })
        .catch((error: unknown) => {
          setImageDrafts(current => current.map(draft => draft.id === id
            ? { ...draft, status: 'failed' }
            : draft))
          toast.error(`图片读取失败：${error instanceof Error
            ? error.message
            : String(error)}`)
        })
    }
  }, [])

  const submitFromInput = useCallback(() => {
    const t = input.trim()
    const refs = imageDrafts
    if ((!t && refs.length === 0) || !activeId || busy || generatingElsewhere)
      return
    setInput('')
    void useChatStore.getState().send(activeId, { text: t, refs }).then((sent) => {
      if (sent) {
        const sentIds = new Set(refs.filter(ref => ref.status === 'ready').map(ref => ref.id))
        setImageDrafts(current => current.filter(draft => !sentIds.has(draft.id)))
      }
    })
  }, [
    activeId,
    busy,
    generatingElsewhere,
    imageDrafts,
    input,
  ])

  /** 可选 agent：引擎可用且未被设置停用（chip 菜单只列这些） */
  const usableAgents = useMemo(() => agents.filter(a => a.available && a.enabled), [agents])

  const handleAddCard = useCallback(
    (card: ChatCardItem, key: string) => {
      if (!activeId)
        return
      void useChatStore.getState().addCard(activeId, key, card, settings.autoDownloadPdf === true)
    },
    [activeId, settings.autoDownloadPdf],
  )

  const handleLocate = useCallback(
    (paperId: string) => {
      setSelId(paperId)
      setView('list')
    },
    [setSelId, setView],
  )

  const startRename = (id: string): void => {
    setEditingId(id)
    setEditName(sessions.find(x => x.id === id)?.title ?? '')
  }

  const commitRename = (): void => {
    if (editingId)
      void useChatStore.getState().renameSession(editingId, editName)
    setEditingId(null)
  }

  const requestDelete = (id: string): void => {
    // 两段式删除：第二次点击确认；3s 未再点自动复位
    if (confirmTimerRef.current != null)
      window.clearTimeout(confirmTimerRef.current)
    if (pendingDeleteId === id) {
      setPendingDeleteId(null)
      void useChatStore.getState().deleteSession(id)
      return
    }
    setPendingDeleteId(id)
    confirmTimerRef.current = window.setTimeout(setPendingDeleteId, 3000, null)
  }

  // 输入块（空态居中 / 有消息贴底两处复用同一元素对象）
  const inputEl = useMemo(() => (
    <>
      {permissionRequest && (
        <PermissionPrompt
          request={permissionRequest}
          onChoice={(requestId, optionId) =>
            activeId
              ? useChatStore.getState().respondToPermission(activeId, requestId, optionId)
              : Promise.resolve()}
        />
      )}
      <ChatInputCard
        value={input}
        onValueChange={setInput}
        onSubmit={submitFromInput}
        onCancel={() => activeId && void useChatStore.getState().cancel(activeId)}
        busy={busy}
        disabled={generatingElsewhere}
        placeholder="向 Agent 提问，或让它搜索论文、读取库内资料…"
        agentSelector={conv?.empty && activeId && conv.agentId
          ? (
              <AgentIdentity
                id={conv.agentId}
                name={agents.find(agent => agent.id === conv.agentId)?.name}
                agents={usableAgents}
                onChange={id => void useChatStore.getState().setAgent(activeId, id)}
              />
            )
          : undefined}
        attachChips={imageDrafts}
        onRemoveChip={id => setImageDrafts(current => current.filter(draft => draft.id !== id))}
        onAddImages={handleAddImages}
        connectionStatus={
          conv?.connecting
            ? { kind: 'connecting' }
            : conv?.connectError
              ? { kind: 'failed', message: conv.connectError }
              : undefined
        }
        onRetryConnection={() => {
          if (!activeId)
            return
          useChatStore.setState((s) => {
            const c = s.convs[activeId]
            if (!c)
              return s
            return {
              convs: {
                ...s.convs,
                [activeId]: { ...c, opened: false, connectError: null },
              },
            }
          })
          void useChatStore.getState().selectSession(activeId)
        }}
        modelOption={modelOption}
        reasoningOption={reasoningOption}
        contextUsage={conv?.contextUsage}
        onModelChange={async (value) => {
          if (!activeId || !modelOption)
            return
          const chatId = activeId
          const store = useChatStore.getState()
          await setModelOptionPreservingReasoning(
            modelOption,
            value,
            () => useChatStore.getState().convs[chatId]?.configOptions ?? [],
            (configId, selected) => store.setConfigOption(chatId, configId, selected),
          )
        }}
        onReasoningChange={async (value) => {
          if (activeId && reasoningOption)
            await useChatStore.getState().setConfigOption(activeId, reasoningOption.id, value)
        }}
        modeOption={modeOption}
        modeState={conv?.modes}
        onModeOptionChange={(configId, value) => {
          if (activeId)
            void useChatStore.getState().setConfigOption(activeId, configId, value)
        }}
        onModeChange={(modeId) => {
          if (activeId)
            void useChatStore.getState().setMode(activeId, modeId)
        }}
      />
    </>
  ), [
    activeId,
    agents,
    busy,
    conv,
    generatingElsewhere,
    handleAddImages,
    imageDrafts,
    input,
    modeOption,
    modelOption,
    reasoningOption,
    permissionRequest,
    submitFromInput,
    usableAgents,
  ])

  // 单飞提示条（其他会话生成中）
  const generatingBanner = generatingElsewhere && generatingSession
    ? (
        <div className="mx-auto mb-1 flex w-full max-w-180 flex-none items-center gap-2 rounded-lg border border-panel-border bg-chipbg px-3 py-1.5 text-xs text-muted">
          <Loader size={12} className="flex-none animate-spin" />
          <span className="min-w-0 truncate">
            「
            {generatingSession.title}
            」正在生成，当前会话暂停输入
          </span>
          <Button
            variant="ghost"
            type="button"
            size="xs"
            onClick={() => void useChatStore.getState().selectSession(generatingId)}
            className="px-1.5"
          >
            <Eye />
            查看
          </Button>
          <Button
            variant="ghost"
            type="button"
            size="xs"
            onClick={() => void useChatStore.getState().cancel(generatingId)}
            className="px-1.5 text-danger-text hover:bg-danger/15 hover:text-danger"
          >
            <Square />
            停止
          </Button>
        </div>
      )
    : null

  return (
    <div className="flex h-full min-h-0 min-w-0 bg-panel">
      {/* 会话栏：展开态列表 / 收起态窄条 */}
      <aside
        className={cn(
          'flex min-h-0 flex-none flex-col border-r border-hairline transition-[width] duration-150',
          clipping && 'overflow-hidden',
          sidebarOpen ? 'w-56' : 'w-11',
        )}
      >
        {/* 头部两态为固定宽度内容层：宽度动画期间零重排，按钮随容器擦入擦出 */}
        <div
          className={cn('relative z-40 flex-none', sidebarOpen ? 'h-11' : 'h-18')}
          data-drag-region
        >
          {/* 展开层：带标签新建钮，固定宽 224px 左锚 */}
          <div
            className={cn(
              'absolute top-0 left-0 flex h-11 w-56 items-center justify-end px-2 transition-opacity duration-150',
              sidebarOpen ? 'opacity-100' : 'pointer-events-none opacity-0',
            )}
          >
            <NewSessionMenu
              agents={agents}
              iconOnly={false}
              onCreate={id => void useChatStore.getState().createSession(id)}
            />
          </div>
          {/* 收起层：纯图标新建钮，固定宽 44px 左锚（避开展开层折叠钮槽位） */}
          <div
            className={cn(
              'absolute top-0 left-0 flex w-11 flex-col items-start px-1.5 pt-10 transition-opacity duration-150',
              sidebarOpen ? 'pointer-events-none opacity-0' : 'opacity-100',
            )}
          >
            <NewSessionMenu
              agents={agents}
              iconOnly
              onCreate={id => void useChatStore.getState().createSession(id)}
            />
          </div>
          {/* 折叠钮：两态同位，置顶保证点击不被内容层拦截 */}
          <Button
            variant="ghost"
            type="button"
            onClick={() => useChatStore.getState().setSidebarOpen(!sidebarOpen)}
            className={cn(ICON_BTN, 'absolute top-2 left-2')}
            title={sidebarOpen ? '收起会话栏' : '展开会话栏'}
          >
            {sidebarOpen
              ? <PanelLeftClose size={15} />
              : <PanelLeftOpen size={15} />}
          </Button>
        </div>
        {sidebarOpen && (
          <div className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto px-2 pb-2">
            {!sessionsLoaded
              ? (
                  <div className="px-2 py-1.5 text-sm text-faint">加载中…</div>
                )
              : sessions.length === 0
                ? (
                    <div className="px-2 py-1.5 text-sm leading-relaxed text-faint"></div>
                  )
                : (
                    sessions.map(s => (
                      <SessionRow
                        key={s.id}
                        title={s.title}
                        active={s.id === activeId}
                        editing={editingId === s.id}
                        editName={editName}
                        confirming={pendingDeleteId === s.id}
                        onSelect={() => void useChatStore.getState().selectSession(s.id)}
                        onStartRename={() => startRename(s.id)}
                        onEditNameChange={setEditName}
                        onCommitRename={commitRename}
                        onCancelRename={() => setEditingId(null)}
                        onRequestDelete={() => requestDelete(s.id)}
                        onConfirmDelete={() => {
                          if (confirmTimerRef.current != null)
                            window.clearTimeout(confirmTimerRef.current)
                          setPendingDeleteId(null)
                          void useChatStore.getState().deleteSession(s.id)
                        }}
                      />
                    ))
                  )}
          </div>
        )}
      </aside>

      {/* 右侧聊天列 */}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <div
          className={cn(
            'relative z-40 flex min-h-11 flex-none items-center gap-1.5 px-3 py-2 pr-titlebar-reserve',
            activeId && conv && session && 'border-b border-hairline',
          )}
          data-drag-region
        >
          {activeId && session
            ? (
                <>
                  <span className="min-w-0 truncate text-sm text-muted" title={session.title}>
                    {session.title}
                  </span>
                  {conv && !conv.empty && (
                    <AgentIdentity
                      id={conv.agentId}
                      name={agents.find(agent => agent.id === conv.agentId)?.name}
                      agents={usableAgents}
                    />
                  )}
                </>
              )
            : null}
          <TitlebarControlsSlot />
        </div>
        {!activeId || !conv || !session
          ? (
              <div className="flex flex-1 flex-col items-center justify-center gap-2 px-4 text-center">
                <MessagesSquare size={28} className="text-faint" />
                <div className="text-base text-muted">选择或新建一个会话，开始与 Agent 对话</div>
                <div className="text-xs leading-relaxed text-faint">
                  Agent 可检索论文、读取库内论文全文与批注、浏览 RSS 与词句收藏。
                </div>
              </div>
            )
          : (
              <>
                {conv.contextRebuilt && (
                  <RecoveryMarker pending={conv.contextSeedPending} missingImages={conv.missingLegacyImages} />
                )}

                {conv.empty
                  ? (
                /* 空态：选择器+输入框组合居中，无问候语 */
                      <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 pb-6">
                        {generatingBanner}
                        <div className="w-full max-w-180">{inputEl}</div>
                      </div>
                    )
                  : (
                      <>
                        {/* 消息流 */}
                        <ConversationHost>
                          <ChatMessages chatId={activeId} busy={busy} onAddCard={handleAddCard} onLocate={handleLocate} />
                        </ConversationHost>

                        {/* 单飞提示：其他会话生成中，输入禁用并提供跳转与停止 */}
                        {generatingBanner}

                        {/* 输入区贴底 */}
                        <div className="flex-none px-4 pt-1 pb-4">
                          <div className="mx-auto w-full max-w-180">{inputEl}</div>
                        </div>
                      </>
                    )}
              </>
            )}
      </div>
    </div>
  )
}
