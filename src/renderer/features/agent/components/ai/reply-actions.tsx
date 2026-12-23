import { Button } from '@renderer/components/ui/Button'
import { logger } from '@renderer/lib/logger'
import { Copy } from 'lucide-react'
import toast from 'react-hot-toast'

const replyTimeFormat = new Intl.DateTimeFormat('zh-CN', {
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
})

function formatDuration(duration: number | undefined): string | undefined {
  if (duration == null || !Number.isFinite(duration) || duration < 0)
    return undefined
  const seconds = Math.round(duration / 1000)
  if (seconds < 1)
    return '用时 <1 秒'
  const hours = Math.floor(seconds / 3600)
  const minutes = Math.floor(seconds % 3600 / 60)
  const remainder = seconds % 60
  const parts: string[] = []
  if (hours)
    parts.push(`${hours} 小时`)
  if (minutes)
    parts.push(`${minutes} 分`)
  if (remainder)
    parts.push(`${remainder} 秒`)
  return `用时 ${parts.join(' ')}`
}

/**
 * @description 显示当前回复的复制操作、整轮耗时和回复时间。
 * @remarks 宿主需提供 group/reply 以控制悬停显示，写入剪贴板失败时显示提示。
 */
export function ReplyActions({ text, at, duration }: { text: string, at?: number, duration?: number }) {
  let validDate: Date | null = null
  if (at != null && Number.isFinite(at) && at > 0) {
    const date = new Date(at)
    if (!Number.isNaN(date.getTime()))
      validDate = date
  }
  const durationText = formatDuration(duration)
  return (
    <div className="pointer-events-none mt-0.5 flex items-center gap-2 self-start text-xs text-faint opacity-0 transition-opacity group-hover/reply:pointer-events-auto group-hover/reply:opacity-100 has-focus-visible:pointer-events-auto has-focus-visible:opacity-100 motion-reduce:transition-none">
      <Button
        variant="ghost"
        size="icon-xs"
        type="button"
        onClick={() => {
          navigator.clipboard.writeText(text).then(
            () => toast.success('已复制'),
            (error) => {
              logger().warn(`[copy-reply] 写剪贴板失败: ${error instanceof Error
                ? error.message
                : String(error)}`)
              toast.error('复制失败，请重试')
            },
          )
        }}
        aria-label="复制这条回复"
        title="复制这条回复"
        className="text-faint"
      >
        <Copy />
      </Button>
      {durationText && <span>{durationText}</span>}
      {validDate && <time dateTime={validDate.toISOString()} title={validDate.toLocaleString()}>{replyTimeFormat.format(validDate)}</time>}
    </div>
  )
}
