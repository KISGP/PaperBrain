/**
 * @description agent 批注面板：右侧聊天流 + 聊天输入卡 +「自动批注本篇」快捷（仅空会话时出现）。
 * 消息区基于 shadcn AI Elements 改造件（ai/：Message/Bubble/Response/MessageScroller/ChainOfThought）；
 * 会话管理：chats.sqlite 内本论文的会话清单（下拉切换/新建/改名/删除），打开自动恢复由承载方（ReaderPdf）驱动。
 */

import { Button } from '@renderer/components/ui/Button'
import { Input } from '@renderer/components/ui/Input'
import { AgentIdentity, AgentMenu } from '@renderer/features/agent/components/ai/agent-selector'
import { Bubble, BubbleContent } from '@renderer/features/agent/components/ai/bubble'
import { ChainOfThought, GeneratingLine } from '@renderer/features/agent/components/ai/chain-of-thought'
import { ChatInputCard } from '@renderer/features/agent/components/ai/chat-input-card'
import { ChatInputImages } from '@renderer/features/agent/components/ai/chat-input-images'
import { CopyReplyButton } from '@renderer/features/agent/components/ai/copy-reply-button'
import { Message, MessageContent } from '@renderer/features/agent/components/ai/message'
import {
  MessageScroller,
  MessageScrollerButton,
  MessageScrollerContent,
  MessageScrollerItem,
  MessageScrollerProvider,
  MessageScrollerViewport,
} from '@renderer/features/agent/components/ai/message-scroller'
import { PermissionPrompt } from '@renderer/features/agent/components/ai/permission-prompt'
import { RecoveryMarker } from '@renderer/features/agent/components/ai/recovery-marker'
import { Response } from '@renderer/features/agent/components/ai/response'
import { setModelOptionPreservingReasoning } from '@renderer/features/agent/lib/modelOptions'
import { type AgentMsg, defaultAgentIdOf, useAgentStore } from '@renderer/features/agent/store'
import { hasMissingLegacyImages } from '@renderer/features/agent/store/chatRows'
import { cn } from '@renderer/lib/cn'
import { isImeComposing } from '@renderer/lib/imeGuard'
import { logger } from '@renderer/lib/logger'
import { paperDocKey } from '@shared/docKey'
import { type ChatSession } from '@shared/types'
import { Check, ChevronDown, Copy, History, Pencil, PictureInPicture2, Plus, Sparkles, Trash2 } from 'lucide-react'
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import toast from 'react-hot-toast'

const ICON_BTN
  = 'flex h-7 w-7 cursor-pointer items-center justify-center rounded-md text-muted transition-colors hover:bg-hover hover:text-text disabled:cursor-default disabled:opacity-40'

const PROSE_CLS
  = 'select-text text-base leading-relaxed text-text '
    + 'prose prose-sm max-w-none prose-p:my-1.5 prose-headings:mt-3 prose-headings:mb-1.5 prose-headings:text-text '
    + 'prose-strong:text-text prose-code:rounded prose-code:bg-chipbg prose-code:px-1 prose-code:py-0.5 prose-code:text-sm '
    + 'prose-pre:bg-chipbg prose-pre:text-sm prose-li:my-0.5 prose-a:text-accent prose-blockquote:border-l-hairline '
    + 'prose-hr:border-hairline'

export interface AgentPanelProps {
  /** 当前激活会话 id（chats.sqlite 行；null/无效时面板显示占位） */
  chatId: string | null
  paperId: string
  fileName: string
  /** 懒取「每页带句子锚点 id 的文本」，打开论文会话时提供 */
  pagesProvider?: () => Promise<string[]>
  /** 弹出为独立聊天窗（停靠面板传入；独立聊天窗内不传则不显示按钮） */
  onUndock?: () => void
}

type RenderItem
  = | { key: number, group: true, items: AgentMsg[], active: boolean }
    | { key: number, group: false, msg: AgentMsg, idx: number }

/**
 * @description agent 批注面板（阅读窗停靠面板与独立聊天窗共用）；memo 隔离几何状态更新。
 */
function AgentPanel({ chatId, paperId, fileName, pagesProvider, onUndock }: AgentPanelProps) {
  const docKey = paperDocKey(paperId, fileName)
  const conv = useAgentStore(s => (chatId ? s.convs[chatId] : undefined))
  const agents = useAgentStore(s => s.agents)
  const agentConf = useAgentStore(s => s.agentConf)
  const presets = useAgentStore(s => s.presets)
  const attachDrafts = useAgentStore(s => s.attachDrafts[docKey])
  const pendingCitation = useAgentStore(s => s.inputCitation[docKey])
  const input = useAgentStore(s => s.inputText[docKey] ?? '')
  const setInput = useCallback((text: string) => useAgentStore.getState().setInputText(docKey, text), [docKey])
  const [sessionMenu, setSessionMenu] = useState(false)
  /** 本论文的库内会话清单（下拉数据源） */
  const [sessions, setSessions] = useState<ChatSession[]>([])
  const [copied, setCopied] = useState(false)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editName, setEditName] = useState('')
  const [pendingDelete, setPendingDelete] = useState<string | null>(null)

  // 清单与预置消息随配置刷新：挂载即拉 + 设置页保存广播后重拉
  useEffect(() => {
    const store = useAgentStore.getState()
    if (!store.agentsLoaded)
      void store.loadAgents()
    void store.loadAgentConf()
    const off = window.api.on('agent-presets-changed', () => void store.loadAgentConf())
    return off
  }, [])

  /** 本论文的会话清单（chats.sqlite 按论文过滤） */
  const refreshSessions = useCallback(async (): Promise<ChatSession[]> => {
    try {
      const rows = (await window.api.chatSessionList())
      const mine = rows.filter(r => r.paperId === paperId && r.fileName === fileName)
      setSessions(mine)
      return mine
    }
    catch (error) {
      logger().warn('[agent] 本论文会话清单加载失败:', error instanceof Error
        ? error.message
        : String(error))
      setSessions([])
      return []
    }
  }, [paperId, fileName])

  useEffect(() => {
    void refreshSessions()
  }, [refreshSessions])

  useEffect(() => {
    return window.api.on('chat-session-title-changed', ({ payload: row }) => {
      if (row?.paperId === paperId && row.fileName === fileName) {
        setSessions(current => current.map(s => s.id === row.id
          ? row
          : s))
      }
    })
  }, [paperId, fileName])

  useEffect(() => {
    if (!sessionMenu)
      return
    const onDown = (e: MouseEvent) => {
      if (!(e.target as HTMLElement).closest('[data-session-menu]'))
        setSessionMenu(false)
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [sessionMenu])

  const msgs = useMemo(() => conv?.msgs ?? [], [conv?.msgs])
  const busy = conv?.busy ?? false
  const modeOption = (conv?.configOptions ?? []).find(option => option.category === 'mode')
  const reasoningOption = (conv?.configOptions ?? []).find(option => option.category === 'thought_level')
  const permissionRequest = conv?.permissionRequests[0]
  /** 可选 agent：引擎可用且未被设置停用（chip 菜单只列这些） */
  const usableAgents = useMemo(
    () => agents.filter(a => a.available && agentConf[a.id]?.enabled !== false),
    [agents, agentConf],
  )
  const current = conv?.agentId ?? defaultAgentIdOf(useAgentStore.getState()) ?? usableAgents[0]?.id ?? 'codex'
  const modelOption = (conv?.configOptions ?? []).find(c => c.category === 'model')

  // 把连续 thought/tool 聚合成过程块（活跃轮 = 最后一段且会话 busy）；其余消息单条渲染
  const items = useMemo<RenderItem[]>(() => {
    const out: RenderItem[] = []
    let i = 0
    while (i < msgs.length) {
      const m = msgs[i]
      if (m.role === 'thought' || m.role === 'tool') {
        const start = i
        const groupItems: AgentMsg[] = []
        while (i < msgs.length && (msgs[i].role === 'thought' || msgs[i].role === 'tool')) {
          groupItems.push(msgs[i])
          i++
        }
        out.push({
          key: msgs[start].id,
          group: true,
          items: groupItems,
          active: busy && i - 1 === msgs.length - 1,
        })
      }
      else {
        out.push({
          key: m.id,
          group: false,
          msg: m,
          idx: i,
        })
        i++
      }
    }
    return out
  }, [msgs, busy])

  const submit = useCallback(() => {
    const t = input.trim()
    const refs = attachDrafts ?? []
    if ((!t && refs.length === 0) || busy || !chatId)
      return
    setInput('')
    void useAgentStore
      .getState()
      .send(chatId, { text: t, refs, pagesProvider })
      .then((ok) => {
        // 发送成功即清引用草稿；失败保留供用户补发
        if (ok)
          useAgentStore.getState().clearAttachDrafts(docKey)
      })
  }, [
    input,
    busy,
    chatId,
    pagesProvider,
    attachDrafts,
    docKey,
    setInput,
  ])

  // 引用 chip 数量增加即聚焦输入卡（面板打开/已开均可；删除减少不抢焦点）
  const [focusSeq, setFocusSeq] = useState(0)
  const lastDraftCountRef = useRef(0)
  useEffect(() => {
    const n = attachDrafts?.length ?? 0
    if (n > lastDraftCountRef.current)
      setFocusSeq(v => v + 1)
    lastDraftCountRef.current = n
  }, [attachDrafts])
  // 选区「添加到聊天」的引用块：追加进输入框文本（markdown 引用格式），随后聚焦
  const lastCiteSeqRef = useRef(0)
  useEffect(() => {
    if (!pendingCitation || pendingCitation.seq <= lastCiteSeqRef.current)
      return
    lastCiteSeqRef.current = pendingCitation.seq
    const cur = useAgentStore.getState().inputText[docKey] ?? ''
    setInput(cur.trim()
      ? `${cur}\n\n${pendingCitation.text}`
      : pendingCitation.text)
    setFocusSeq(v => v + 1)
    useAgentStore.getState().consumeInputCitation(docKey)
  }, [pendingCitation, docKey, setInput])

  /** 新建会话（当前 agent）并刷新清单 */
  const createSession = useCallback(
    async (agentId: string): Promise<void> => {
      await useAgentStore.getState().createSession({
        docKey,
        agentId,
        paperId,
        fileName,
        pagesProvider,
      })
      await refreshSessions()
    },
    [
      docKey,
      paperId,
      fileName,
      pagesProvider,
      refreshSessions,
    ],
  )

  const copyDebug = useCallback(async () => {
    const snapshot = {
      exportedAt: new Date().toISOString(),
      docKey,
      chatId,
      agentId: conv?.agentId ?? null,
      acpSessionId: conv?.acpSessionId ?? null,
      messages: msgs.map(m => ({ role: m.role, text: m.text, dur: m.dur })),
      annotations: conv?.annCalls ?? [],
    }
    await navigator.clipboard.writeText(JSON.stringify(snapshot, null, 2))
    setCopied(true)
    window.setTimeout(setCopied, 1200, false)
  }, [
    docKey,
    chatId,
    conv?.agentId,
    conv?.acpSessionId,
    conv?.annCalls,
    msgs,
  ])

  const commitRename = useCallback(
    async (id: string): Promise<void> => {
      const name = editName.trim()
      setEditingId(null)
      if (!name)
        return
      try {
        await window.api.chatSessionRename(id, name)
        await refreshSessions()
      }
      catch (e) {
        toast.error(e instanceof Error
          ? e.message
          : String(e))
      }
    },
    [editName, refreshSessions],
  )

  const deleteSession = useCallback(
    async (id: string): Promise<void> => {
      if (pendingDelete !== id) {
        setPendingDelete(id)
        window.setTimeout(() => setPendingDelete(cur => (cur === id
          ? null
          : cur)), 3000)
        return
      }
      setPendingDelete(null)
      try {
        await window.api.chatSessionDelete(id)
        useAgentStore.getState().forgetConv(id)
        const rest = await refreshSessions()
        if (rest.length)
          await useAgentStore.getState().selectSession(docKey, rest[0].id, { pagesProvider })
      }
      catch (e) {
        toast.error(e instanceof Error
          ? e.message
          : String(e))
      }
    },
    [
      pendingDelete,
      docKey,
      pagesProvider,
      refreshSessions,
    ],
  )

  return (
    <div className="@container flex h-full min-h-0 flex-col bg-panel">
      {/* 工具栏：会话管理、弹出和复制调试 */}
      <div className="flex flex-none items-center gap-1 border-b border-hairline px-2 py-1">
        <div data-session-menu className="relative">
          <Button
            variant="ghost"
            type="button"
            onClick={() => setSessionMenu(v => !v)}
            className="flex cursor-pointer items-center gap-1 rounded-md px-1.5 py-1 text-sm text-muted transition-colors hover:bg-hover hover:text-text"
            title="切换会话"
          >
            <History size={13} />
            <span className="hidden @min-[21rem]:inline">会话</span>
            <ChevronDown size={11} />
          </Button>
          {sessionMenu && (
            <div className="absolute top-full left-0 z-30 mt-1 max-h-64 w-60 overflow-y-auto rounded-lg border border-panel-border bg-panel py-1 shadow-lg">
              {sessions.length === 0
                ? (
                    <div className="px-2.5 py-1.5 text-sm text-faint">本论文还没有会话</div>
                  )
                : (
                    sessions.map(s => (
                      <div key={s.id} className="group relative flex items-center">
                        {editingId === s.id
                          ? (
                              <Input
                                autoFocus
                                size="prop"
                                value={editName}
                                onChange={e => setEditName(e.target.value)}
                                onBlur={() => void commitRename(s.id)}
                                onKeyDown={(e) => {
                                  if (isImeComposing(e))
                                    return
                                  if (e.key === 'Enter')
                                    void commitRename(s.id)
                                  if (e.key === 'Escape')
                                    setEditingId(null)
                                }}
                                className="min-w-0 flex-1 text-sm"
                              />
                            )
                          : (
                              <>
                                <Button
                                  variant="ghost"
                                  type="button"
                                  onClick={() => {
                                    setSessionMenu(false)
                                    void useAgentStore.getState().selectSession(docKey, s.id, { pagesProvider })
                                  }}
                                  className="flex min-w-0 flex-1 cursor-pointer items-center justify-between gap-2 px-2.5 py-1.5 text-left text-sm text-muted transition-colors hover:bg-hover hover:text-text"
                                  title={s.title}
                                >
                                  <span className="min-w-0 truncate">{s.title}</span>
                                  {chatId === s.id && <Check size={12} className="flex-none text-accent" />}
                                </Button>
                                <span className="absolute right-1 hidden items-center gap-0.5 group-hover:flex">
                                  <Button
                                    variant="ghost"
                                    type="button"
                                    onClick={() => {
                                      setEditingId(s.id)
                                      setEditName(s.title)
                                    }}
                                    className="flex size-5 cursor-pointer items-center justify-center rounded text-faint hover:bg-hover hover:text-text"
                                    title="重命名"
                                  >
                                    <Pencil size={11} />
                                  </Button>
                                  <Button
                                    variant="ghost"
                                    type="button"
                                    onClick={() => void deleteSession(s.id)}
                                    className={cn(
                                      'flex size-5 cursor-pointer items-center justify-center rounded hover:bg-hover',
                                      pendingDelete === s.id
                                        ? 'text-danger-text'
                                        : 'text-faint hover:text-danger-text',
                                    )}
                                    title={pendingDelete === s.id
                                      ? '再次点击确认删除'
                                      : '删除会话'}
                                  >
                                    <Trash2 size={11} />
                                  </Button>
                                </span>
                              </>
                            )}
                      </div>
                    ))
                  )}
            </div>
          )}
        </div>
        {conv && (msgs.length > 0 || busy) && (
          <AgentIdentity
            id={current}
            name={agents.find(agent => agent.id === current)?.name}
            agents={usableAgents}
            className="max-w-20 shrink @min-[21rem]:max-w-24 @sm:max-w-32 @md:max-w-40"
          />
        )}
        <div className="ml-auto flex items-center gap-1">
          {onUndock && (
            <Button
              variant="ghost"
              type="button"
              onClick={onUndock}
              className={ICON_BTN}
              title="弹出为独立聊天窗口"
            >
              <PictureInPicture2 size={14} />
            </Button>
          )}
          <Button
            variant="ghost"
            type="button"
            onClick={() => void copyDebug()}
            className={ICON_BTN}
            title={copied ? '已复制' : '复制调试信息（JSON）'}
            disabled={msgs.length === 0 && (conv?.annCalls.length ?? 0) === 0}
          >
            {copied
              ? <Check size={14} />
              : <Copy size={14} />}
          </Button>
          <AgentMenu
            agents={usableAgents}
            selectedId={current}
            onSelect={id => void createSession(id)}
            label="新建会话，选择 Agent"
            className="flex cursor-pointer items-center gap-1 rounded-md px-1.5 py-1 text-sm text-muted transition-colors hover:bg-hover hover:text-text disabled:cursor-default disabled:opacity-40"
            trigger={(
              <>
                <Plus size={13} />
                <span className="hidden @min-[21rem]:inline">新会话</span>
                <ChevronDown size={11} />
              </>
            )}
          />
        </div>
      </div>

      {/* 消息流：Message Scroller（自动贴底 + 回底钮） */}
      {conv?.contextRebuilt && (
        <RecoveryMarker
          pending={conv.contextSeedPending}
          missingImages={hasMissingLegacyImages(msgs)}
        />
      )}
      <MessageScrollerProvider>
        <MessageScroller className="min-h-0 flex-1">
          <MessageScrollerViewport>
            <MessageScrollerContent className="gap-3 p-3">
              {msgs.length === 0
                ? (
                    !conv?.connecting && (
                      <div className="mt-8 flex flex-col items-center gap-2 px-2 text-center">
                        <div className="text-base text-muted">{busy ? '正在生成…' : '有什么可以帮你的吗？'}</div>
                        {!busy && (
                          <div className="text-xs leading-relaxed text-faint">就论文提问，或点下方预置指令开始。</div>
                        )}
                      </div>
                    )
                  )
                : (
                    items.map((it) => {
                      const isLastEntry = it.group
                        ? false
                        : it.idx === msgs.length - 1
                      const anchor = busy && (it.group ? it.active : isLastEntry)
                      return (
                        <MessageScrollerItem key={it.key} scrollAnchor={anchor}>
                          {it.group
                            ? (
                                <ChainOfThought items={it.items} active={it.active} />
                              )
                            : it.msg.role === 'user'
                              ? (
                                  <Message align="end">
                                    <MessageContent>
                                      <Bubble align="end" variant="muted" className="whitespace-pre-wrap">
                                        <BubbleContent className="select-text">{it.msg.text}</BubbleContent>
                                        <ChatInputImages message={it.msg} />
                                      </Bubble>
                                    </MessageContent>
                                  </Message>
                                )
                              : it.msg.role === 'assistant'
                                ? (
                                    <Message>
                                      <MessageContent className="group relative">
                                        <Response className={PROSE_CLS}>{it.msg.text}</Response>
                                        {busy && isLastEntry && (
                                          <span className="ml-0.5 inline-block h-3.5 w-0.5 animate-pulse bg-accent align-text-bottom" />
                                        )}
                                        <CopyReplyButton text={it.msg.text} />
                                      </MessageContent>
                                    </Message>
                                  )
                                : it.msg.role === 'error'
                                  ? (
                                      <div className="self-stretch rounded-lg border border-danger/40 px-3 py-2 text-sm leading-relaxed whitespace-pre-wrap text-danger-text select-text">
                                        {it.msg.text}
                                      </div>
                                    )
                                  : it.msg.role === 'system'
                                    ? (
                                        <div className="self-center rounded-md border border-hairline px-3 py-1.5 text-xs text-faint">
                                          {it.msg.text}
                                        </div>
                                      )
                                    : (
                                        <div className="flex items-center gap-1.5 text-xs text-faint">{it.msg.text}</div>
                                      )}
                        </MessageScrollerItem>
                      )
                    })
                  )}
              {busy && (msgs.length === 0 || msgs[msgs.length - 1].role === 'user') && <GeneratingLine />}
            </MessageScrollerContent>
          </MessageScrollerViewport>
          <MessageScrollerButton />
        </MessageScroller>
      </MessageScrollerProvider>

      {/* 输入区（聊天输入卡）；空会话时上方纵向列出预置消息，点击整条发送 */}
      <div className="flex-none p-2">
        {msgs.length === 0 && presets.length > 0 && (
          <div className="mb-1.5 flex flex-col gap-1.5">
            {presets.map(p => (
              <Button
                variant="ghost"
                key={`${p.title}-${p.text}`}
                type="button"
                onClick={() => {
                  if (chatId)
                    void useAgentStore.getState().send(chatId, { text: p.text, pagesProvider })
                }}
                disabled={busy || !chatId}
                title={p.text}
                className="flex w-fit cursor-pointer items-center gap-1.5 rounded-lg border border-panel-border bg-panel px-3 py-2 text-left text-sm text-text transition-colors hover:bg-hover disabled:cursor-default disabled:opacity-40"
              >
                <Sparkles size={13} className="flex-none text-accent" />
                <span className="min-w-0 truncate">{p.title}</span>
              </Button>
            ))}
          </div>
        )}
        {permissionRequest && (
          <PermissionPrompt
            request={permissionRequest}
            onChoice={(requestId, optionId) =>
              chatId
                ? useAgentStore.getState().respondToPermission(chatId, requestId, optionId)
                : Promise.resolve()}
          />
        )}
        <ChatInputCard
          value={input}
          onValueChange={setInput}
          onSubmit={submit}
          onCancel={() => chatId && void useAgentStore.getState().cancel(chatId)}
          busy={busy}
          disabled={!chatId}
          agentSelector={(!chatId || (conv && msgs.length === 0 && !busy)) && current
            ? (
                <AgentIdentity
                  id={current}
                  name={agents.find(agent => agent.id === current)?.name}
                  agents={usableAgents}
                  onChange={id => void createSession(id)}
                />
              )
            : undefined}
          attachChips={attachDrafts}
          onRemoveChip={id => useAgentStore.getState().removeAttachDraft(docKey, id)}
          focusSignal={focusSeq}
          placeholder={chatId ? '向 agent 提问或下达批注指令…' : '会话准备中…'}
          connectionStatus={
            conv?.connecting
              ? { kind: 'connecting' }
              : conv?.connectError
                ? { kind: 'failed', message: conv.connectError }
                : undefined
          }
          onRetryConnection={() => {
            if (!chatId)
              return
            useAgentStore.setState((s) => {
              const c = s.convs[chatId]
              if (!c)
                return s
              return {
                convs: {
                  ...s.convs,
                  [chatId]: { ...c, opened: false, connectError: null },
                },
              }
            })
            void useAgentStore.getState().selectSession(docKey, chatId, { pagesProvider })
          }}
          modelOption={modelOption}
          reasoningOption={reasoningOption}
          contextUsage={conv?.contextUsage}
          onModelChange={async (value) => {
            if (!chatId || !modelOption)
              return
            const currentChatId = chatId
            const store = useAgentStore.getState()
            await setModelOptionPreservingReasoning(
              modelOption,
              value,
              () => useAgentStore.getState().convs[currentChatId]?.configOptions ?? [],
              (configId, selected) => store.setConfigOption(currentChatId, configId, selected),
            )
          }}
          onReasoningChange={async (value) => {
            if (chatId && reasoningOption)
              await useAgentStore.getState().setConfigOption(chatId, reasoningOption.id, value)
          }}
          modeOption={modeOption}
          modeState={conv?.modes}
          onModeOptionChange={(configId, value) => {
            if (chatId)
              void useAgentStore.getState().setConfigOption(chatId, configId, value)
          }}
          onModeChange={(modeId) => {
            if (chatId)
              void useAgentStore.getState().setMode(chatId, modeId)
          }}
        />
      </div>
    </div>
  )
}

// memo：props 全稳定引用（chatId/文件名/稳定回调），几何与缩放更新不再触发聊天面板重渲染
export default memo(AgentPanel)
