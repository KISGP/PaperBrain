/**
 * @description 注释：Typora 式 Markdown 所见即所得（MarkdownInput）；本地即时输入，350ms 防抖后回写。
 */

import { MarkdownInput } from '@renderer/features/markdown/components/MarkdownInput'
import { CommentBox as skin } from '@renderer/themes/parts/papers'
import { type Paper, type PaperPatch } from '@shared/types'
import { useRef, useState } from 'react'

export default function CommentBox({
  paper,
  onPatch,
}: {
  paper: Paper
  onPatch: (id: string, patch: PaperPatch) => void
}) {
  const [val, setVal] = useState(paper.comment || '')
  const timerRef = useRef<number | null>(null)
  const [previousPaperId, setPreviousPaperId] = useState(paper.id)
  if (previousPaperId !== paper.id) {
    setPreviousPaperId(paper.id)
    setVal(paper.comment || '')
  }
  const onChange = (v: string) => {
    setVal(v)
    if (timerRef.current)
      window.clearTimeout(timerRef.current)
    timerRef.current = window.setTimeout(onPatch, 350, paper.id, { comment: v })
  }
  return (
    <MarkdownInput
      value={val}
      paperId={paper.id}
      imageEditing={false}
      placeholder="添加注释…（支持 Markdown）"
      className={skin.MarkdownInput}
      contentClassName={skin.MarkdownInput2}
      onChange={onChange}
    />
  )
}
