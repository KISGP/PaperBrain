import type { Annotation } from '@shared/types'
import MarkdownInput from '@renderer/components/ui/MarkdownInput'

/* 批注卡评论输入：Typora 式所见即所得（MarkdownInput，单层渲染无预览区），可编辑表面铺满整列（padding 内移到 ProseMirror 根上），点击一律由 TipTap 就近定位光标。
   手动新建的空批注自动聚焦（focusAnnId 匹配；agent 批量落卡不聚焦）；失焦自动保存、Esc 还原已存值（组件内处理）。 */
export default function CardComment({
  a,
  onSave,
  focusAnnId,
}: {
  a: Annotation
  onSave: (id: string, value: string) => void
  /** 手动创建聚焦提示的批注 id */
  focusAnnId?: string
}) {
  return (
    <MarkdownInput
      value={a.comment || ''}
      placeholder="添加评论…"
      autoFocus={a.comment === '' && a.id === focusAnnId}
      contentClassName="p-2 annotation-comment"
      avoidInitialMathSourceEdit
      onBlur={md => onSave(a.id, md)}
    />
  )
}
