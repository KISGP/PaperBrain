/**
 * @description 全局聊天页消息流：shadcn AI Elements 改造件渲染（Message/Bubble/Response/ChainOfThought）；
 * search_papers 工具消息经 renderToolBody 渲染为题录卡片（含卡片的过程块以 keepOpen 锁定展开）。
 */

import { Bubble, BubbleContent } from '@renderer/features/agent/components/ai/bubble'
import { ChainOfThought, GeneratingLine, toolInfo } from '@renderer/features/agent/components/ai/chain-of-thought'
import { ChatInputImages } from '@renderer/features/agent/components/ai/chat-input-images'
import { ChatNotice } from '@renderer/features/agent/components/ai/chat-notice'
import { Message, MessageContent } from '@renderer/features/agent/components/ai/message'
import { MessageScrollerItem } from '@renderer/features/agent/components/ai/message-scroller'
import { type DisplayRecoveryMarker, RecoveryMarkerAt, useChatRecoveryMarkers } from '@renderer/features/agent/components/ai/recovery-marker'
import { ReplyActions } from '@renderer/features/agent/components/ai/reply-actions'
import { StreamingResponse } from '@renderer/features/agent/components/ai/streaming-response'
import { parseSearchCards, SearchCards } from '@renderer/features/agent/components/SearchCards'
import { type AgentMsg } from '@renderer/features/agent/store'
import { type ChatCardItem, useChatStore } from '@renderer/features/agent/store/chat'
import { Fragment, memo, useCallback } from 'react'

const NO_MESSAGES: AgentMsg[] = []

const PROSE_CLS
  = 'select-text text-base leading-relaxed text-text '
    + 'prose prose-sm max-w-none prose-p:my-1.5 prose-headings:mt-3 prose-headings:mb-1.5 prose-headings:text-text '
    + 'prose-strong:text-text prose-code:rounded prose-code:bg-chipbg prose-code:px-1 prose-code:py-0.5 prose-code:text-sm '
    + 'prose-pre:bg-chipbg prose-pre:text-sm prose-li:my-0.5 prose-a:text-accent prose-blockquote:border-l-hairline '
    + 'prose-hr:border-hairline'

/**
 * @description 工具行是否为 search_papers 调用且有可解析结果（题录卡片渲染 + 过程块 keepOpen 判定）。
 */
function searchCardsOf(m: AgentMsg): { results: ChatCardItem[], source: string } | null {
  if (!toolInfo(m.text).title.startsWith('search_papers'))
    return null
  const firstText = m.output?.find(b => b.type === 'text')
  if (!firstText)
    return null
  return parseSearchCards(firstText.text)
}

type RenderItem
  = | { key: number, group: true, items: AgentMsg[], active: boolean, keepOpen: boolean, idx: number }
    | { key: number, group: false, msg: AgentMsg, idx: number }

/**
 * @description 消息流渲染体：连续 thought/tool 聚合为 ChainOfThought 过程块，其余单条渲染。
 */
function MessageList({
  msgs,
  busy,
  offset,
  markers,
  onDismiss,
  showEnd = false,
  onAddCard,
  onLocate,
}: MessageActions & {
  msgs: AgentMsg[]
  busy: boolean
  offset: number
  markers: DisplayRecoveryMarker[]
  onDismiss: (beforeSeq: number) => Promise<void>
  showEnd?: boolean
}) {
  const cardStates = useChatStore(s => s.cardStates)
  const renderToolBody = useCallback((m: AgentMsg) => {
    const cards = searchCardsOf(m)
    if (!cards?.results.length)
      return null
    return (
      <SearchCards
        cards={cards.results}
        msgId={m.id}
        cardStates={cardStates}
        onAdd={onAddCard}
        onLocate={onLocate}
      />
    )
  }, [cardStates, onAddCard, onLocate])
  const items: RenderItem[] = []
  let i = 0
  while (i < msgs.length) {
    const m = msgs[i]
    if (m.role === 'thought' || m.role === 'tool') {
      const start = i
      const groupItems: AgentMsg[] = []
      while (i < msgs.length && (msgs[i].role === 'thought' || msgs[i].role === 'tool')
        && (i === start || !markers.some(marker => marker.beforeSeq === offset + i))) {
        groupItems.push(msgs[i])
        i++
      }
      const keepOpen = groupItems.some(g => searchCardsOf(g)?.results.length)
      // 活跃 = 仍在生成且该组是最后一段（同轮多段时只有当前段显示「正在执行…」，前段转完成态摘要）
      items.push({
        key: groupItems[0].id,
        group: true,
        idx: start,
        items: groupItems,
        active: busy && i - 1 === msgs.length - 1,
        keepOpen,
      })
    }
    else {
      items.push({
        key: m.id,
        group: false,
        msg: m,
        idx: i,
      })
      i++
    }
  }

  // 首事件到达前的忙碌占位：末条还是用户消息（无思考/工具/回复物）时显示等待行
  const lastMsg = msgs[msgs.length - 1]
  const waiting = busy && (msgs.length === 0 || lastMsg.role === 'user')

  const renderItem = (it: RenderItem) => {
    if (it.group) {
      return (
        <ChainOfThought
          key={it.key}
          items={it.items}
          active={it.active}
          keepOpen={it.keepOpen}
          renderToolBody={renderToolBody}
        />
      )
    }
    const m = it.msg
    const isLast = it.idx === msgs.length - 1
    if (m.role === 'user') {
      return (
        <Message key={m.id} align="end">
          <MessageContent>
            <Bubble align="end" variant="muted" className="whitespace-pre-wrap">
              <BubbleContent className="select-text">{m.text}</BubbleContent>
              <ChatInputImages message={m} />
            </Bubble>
          </MessageContent>
        </Message>
      )
    }
    if (m.role === 'assistant') {
      return (
        <Message key={m.id} className="group/reply">
          <MessageContent className="group relative">
            <StreamingResponse className={PROSE_CLS} text={m.text} streaming={busy && isLast} interrupted={!isLast || (!busy && !!m.incomplete)} />
            <ReplyActions text={m.text} at={m.at} duration={m.incomplete ? undefined : m.dur} />
          </MessageContent>
        </Message>
      )
    }
    if (m.role === 'error' || m.role === 'system')
      return <ChatNotice kind={m.role} text={m.text} />
    return null
  }
  return (
    <>
      {items.map(it => (
        <Fragment key={it.key}>
          <RecoveryMarkerAt beforeSeq={offset + it.idx} markers={markers} onDismiss={onDismiss} />
          <MessageScrollerItem className="flex flex-col">{renderItem(it)}</MessageScrollerItem>
        </Fragment>
      ))}
      {showEnd && <RecoveryMarkerAt beforeSeq={offset + msgs.length} markers={markers} onDismiss={onDismiss} />}
      {waiting && <GeneratingLine />}
    </>
  )
}

interface MessageActions {
  onAddCard: (card: ChatCardItem, key: string) => void
  onLocate: (paperId: string) => void
}

const History = memo(MessageList, (prev, next) =>
  prev.busy === next.busy
  && prev.offset === next.offset
  && prev.onDismiss === next.onDismiss
  && prev.markers.length === next.markers.length
  && prev.markers.every((marker, i) => marker.beforeSeq === next.markers[i].beforeSeq
    && marker.pending === next.markers[i].pending && marker.missingImages === next.markers[i].missingImages)
  && prev.onAddCard === next.onAddCard
  && prev.onLocate === next.onLocate
  && prev.msgs.length === next.msgs.length
  && prev.msgs.every((msg, i) => msg === next.msgs[i]))

function ChatMessagesInner({ chatId, busy, ...actions }: MessageActions & { chatId: string, busy: boolean }) {
  // 按用户消息划分轮次，工具回填修改历史消息时仍能刷新对应内容。
  const msgs = useChatStore(s => s.convs[chatId]?.msgs)
  const { markers, dismiss } = useChatRecoveryMarkers(chatId, msgs ?? NO_MESSAGES)
  if (!msgs)
    return null
  const start = Math.max(0, msgs.findLastIndex(m => m.role === 'user'))
  return (
    <>
      <History msgs={msgs.slice(0, start)} busy={false} offset={0} markers={markers} onDismiss={dismiss} {...actions} />
      <MessageList msgs={msgs.slice(start)} busy={busy} offset={start} markers={markers} onDismiss={dismiss} showEnd {...actions} />
    </>
  )
}

export const ChatMessages = memo(ChatMessagesInner)
