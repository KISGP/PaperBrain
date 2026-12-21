/**
 * @description 展示聊天消息中持久化恢复的用户图片附件。
 */

import { type AgentMsg } from '@renderer/features/agent/store'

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
    <div className="mt-2 flex max-w-full flex-wrap justify-end gap-2">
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
            className="max-h-48 max-w-56 rounded-md border border-hairline object-contain"
          />
        )
      })}
    </div>
  )
}
