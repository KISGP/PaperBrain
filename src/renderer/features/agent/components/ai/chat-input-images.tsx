/**
 * @description 展示聊天消息中持久化恢复的用户图片附件。
 */

import { type AgentMsg } from '@renderer/features/agent/store'
import { cn } from '@renderer/lib/cn'
import { chatInputImages as skin } from '@renderer/themes/parts/agent'

/**
 * @description 在用户气泡下显示已保存的图片输入块。
 * @param message 用户消息。
 */
export function ChatInputImages({ message }: { message: AgentMsg }) {
  const images = message.inputParts?.filter((part): part is Extract<NonNullable<AgentMsg['inputParts']>[number], { type: 'image' }> => part.type === 'image') ?? []
  if (!images.length)
    return null
  const keyCounts = new Map<string, number>()
  return (
    <div className={cn('flex max-w-full flex-wrap justify-end', skin.container)}>
      {images.map((image, index) => {
        const fingerprint = `${image.mimeType}:${image.data.length}:${image.data.slice(0, 32)}:${image.data.slice(-32)}`
        const occurrence = keyCounts.get(fingerprint) ?? 0
        keyCounts.set(fingerprint, occurrence + 1)
        return (
          <img
            key={`${message.id}-${fingerprint}-${occurrence}`}
            src={`data:${image.mimeType};base64,${image.data}`}
            alt={`用户发送的图片 ${index + 1}`}
            loading="lazy"
            className={cn('max-h-48 max-w-56 object-contain', skin.img)}
          />
        )
      })}
    </div>
  )
}
