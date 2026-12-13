import { MarkdownInput } from '@renderer/components/widget/markdown-input'
import { type Annotation } from '@shared/types'

export default function CardComment({
  a,
  paperId,
  onSave,
  focusAnnId,
}: {
  a: Annotation
  paperId: string
  onSave: (id: string, value: string) => void
  /** 手动创建聚焦提示的批注 id */
  focusAnnId?: string
}) {
  return (
    <MarkdownInput
      value={a.comment || ''}
      paperId={paperId}
      imageEditing={false}
      placeholder="添加评论…"
      autoFocus={!a.comment?.trim() && a.id === focusAnnId}
      contentClassName="p-2 annotation-comment"
      avoidInitialMathSourceEdit
      onBlur={md => onSave(a.id, md)}
    />
  )
}
