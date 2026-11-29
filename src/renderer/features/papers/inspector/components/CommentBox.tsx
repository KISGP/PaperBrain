import type { Paper } from '@shared/types'
// 注释：Typora 式 Markdown 所见即所得（MarkdownInput）；本地即时输入，350ms 防抖后回写。
import { useEffect, useRef, useState } from 'react'
import MarkdownInput from '@/components/ui/MarkdownInput'

export default function CommentBox({
  paper,
  onPatch,
}: {
  paper: Paper
  onPatch: (id: string, patch: Partial<Paper>) => void
}) {
  const [val, setVal] = useState(paper.comment || '')
  const timer = useRef<number | null>(null)
  useEffect(() => {
    setVal(paper.comment || '')
  }, [paper.id])
  const onChange = (v: string) => {
    setVal(v)
    if (timer.current)
      window.clearTimeout(timer.current)
    timer.current = window.setTimeout(onPatch, 350, paper.id, { comment: v })
  }
  return (
    <MarkdownInput
      value={val}
      placeholder="添加注释…（支持 Markdown）"
      className="rounded-md border border-chipborder bg-panel"
      contentClassName="p-2"
      onChange={onChange}
    />
  )
}
