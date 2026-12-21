/**
 * @description 聊天会话上下文重建提示，使用 Marker 的图标与内容组合。
 */

import { Marker, MarkerContent, MarkerIcon } from '@renderer/components/ui/marker'
import { Check, RotateCcw } from 'lucide-react'

/**
 * @description 展示历史注入的待办/完成状态及不可恢复资料边界。
 * @param props.pending 是否等待下一条用户消息时注入本地历史。
 * @param props.missingImages 旧消息是否含有只保存了文字标签的图片引用。
 */
export function RecoveryMarker({ pending, missingImages }: { pending: boolean, missingImages: boolean }) {
  return (
    <Marker
      role="status"
      aria-live="polite"
      className="mx-3 my-2 flex-none items-start gap-2.5 rounded-md border border-hairline bg-chipbg px-3 py-2 text-xs text-muted"
    >
      <MarkerIcon className="mt-0.5 flex size-4 items-center justify-center rounded-full bg-accent/10 text-accent">
        {pending
          ? <RotateCcw size={11} aria-hidden="true" />
          : <Check size={11} aria-hidden="true" />}
      </MarkerIcon>
      <MarkerContent className="leading-relaxed">
        <span className="block font-medium text-text">
          {pending ? '下一条消息将带入已保存的聊天历史' : '已将本地聊天历史带入新上下文'}
        </span>
        <span className="block">历史工具结果作为文字记录，不会由应用自动重放工具调用。</span>
        {missingImages && (
          <span className="block">部分旧图片没有保存原始数据；恢复后只保留当时的文字标注。</span>
        )}
      </MarkerContent>
    </Marker>
  )
}
