/**
 * @description 聊天流中的历史恢复提示及其跨窗口状态。
 */

import { Marker, MarkerContent } from '@renderer/components/ui/marker'
import { cn } from '@renderer/lib/cn'
import { logger } from '@renderer/lib/logger'
import { recoveryMarker as skin } from '@renderer/themes/parts/agent'
import { type ChatRecoveryMarker } from '@shared/types'
import { Info, X } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import toast from 'react-hot-toast'

const NO_MARKERS: ChatRecoveryMarker[] = []

/**
 * @description 订阅当前会话的历史恢复提示。
 * @param chatId 当前会话标识。
 * @returns 提示列表和关闭操作。
 */
export function useChatRecoveryMarkers(chatId: string | null) {
  const [state, setState] = useState<{ chatId: string, markers: ChatRecoveryMarker[] } | null>(null)
  useEffect(() => {
    if (!chatId)
      return
    let active = true
    let revision = 0
    const load = async () => {
      const current = ++revision
      try {
        const markers = await window.api.chatRecoveryList(chatId)
        if (active && current === revision)
          setState({ chatId, markers })
      }
      catch (error) {
        logger().warn('[agent] 历史恢复提示加载失败：', error instanceof Error
          ? error.message
          : String(error))
      }
    }
    const off = window.api.on('chat-recovery-changed', ({ payload }) => {
      if (payload.chatId === chatId)
        void load()
    })
    void load()
    return () => {
      active = false
      off()
    }
  }, [chatId])

  const dismiss = useCallback(async (beforeSeq: number) => {
    if (!chatId)
      return
    try {
      await window.api.chatRecoveryDismiss(chatId, beforeSeq)
      setState(current => current?.chatId === chatId
        ? {
            ...current,
            markers: current.markers.filter(marker => marker.beforeSeq !== beforeSeq),
          }
        : current)
    }
    catch (error) {
      logger().warn('[agent] 历史恢复提示关闭失败：', error instanceof Error
        ? error.message
        : String(error))
      toast.error('关闭历史恢复提示失败')
    }
  }, [chatId])

  const markers = state?.chatId === chatId
    ? state.markers
    : NO_MARKERS
  return { markers, dismiss }
}

export function RecoveryMarkerAt({
  beforeSeq,
  markers,
  onDismiss,
}: {
  beforeSeq: number
  markers: ChatRecoveryMarker[]
  onDismiss: (beforeSeq: number) => Promise<void>
}) {
  const marker = markers.find(item => item.beforeSeq === beforeSeq)
  return marker
    ? <RecoveryMarker marker={marker} onDismiss={onDismiss} />
    : null
}

/**
 * @description 在消息边界展示可关闭的历史恢复提示。
 */
export function RecoveryMarker({
  marker,
  onDismiss,
}: {
  marker: ChatRecoveryMarker
  onDismiss: (beforeSeq: number) => Promise<void>
}) {
  const [expanded, setExpanded] = useState(false)
  const [closing, setClosing] = useState(false)
  return (
    <div className={skin.hint}>
      <Marker variant="separator">
        <MarkerContent className={cn('flex items-center', skin.MarkerContent)}>
          <span>{marker.pending ? '历史上下文待恢复' : '已恢复历史上下文'}</span>
          <button
            type="button"
            className={cn('cursor-pointer', skin.hint2)}
            aria-label="查看历史恢复说明"
            aria-expanded={expanded}
            onClick={() => setExpanded(value => !value)}
          >
            <Info size={13} />
          </button>
          <button
            type="button"
            className={cn('cursor-pointer disabled:cursor-default', skin.hint2)}
            aria-label="关闭历史恢复提示"
            disabled={closing}
            onClick={() => {
              setClosing(true)
              void onDismiss(marker.beforeSeq).finally(() => setClosing(false))
            }}
          >
            <X size={13} />
          </button>
        </MarkerContent>
      </Marker>
      {expanded && (
        <div className={cn('text-center', skin.container)}>
          <div>{marker.pending ? '下一条消息将带入已保存的聊天历史。' : '已将本地聊天历史带入新上下文。'}</div>
          <div>历史工具结果作为文字记录，不会自动重放工具调用。</div>
        </div>
      )}
    </div>
  )
}
