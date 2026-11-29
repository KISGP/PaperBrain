// 回复末尾常驻复制钮：icon-only 不推移文档流，点击全文写剪贴板。
import { Copy } from 'lucide-react'
import toast from 'react-hot-toast'
import { Button } from '@/components/ui/Button'
import { logger } from '@/lib/logger'

/**
 * @description 单条 agent 回复的复制按钮，宿主渲染在回复正文之后。
 * @param text 复制写入剪贴板的回复全文。
 * @remarks 写入失败(窗口失焦等)弹失败提示,不静默。
 */
export function CopyReplyButton({ text }: { text: string }) {
  return (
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
      title="复制这条回复"
      className="mt-0.5 cursor-pointer self-start text-faint"
    >
      <Copy />
    </Button>
  )
}
