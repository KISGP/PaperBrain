import { MarkdownInput } from '@renderer/components/widget/markdown-input'
import { type Annotation } from '@shared/types'
import { useEffect, useRef, useState } from 'react'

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
  const hostRef = useRef<HTMLDivElement>(null)
  const [visible, setVisible] = useState(false)
  const [focused, setFocused] = useState(false)
  const heightRef = useRef(0)
  useEffect(() => {
    const host = hostRef.current
    if (!host)
      return
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting && host.firstElementChild)
        heightRef.current = entry.boundingClientRect.height
      setVisible(entry.isIntersecting)
    }, { rootMargin: '240px' })
    observer.observe(host)
    return () => observer.disconnect()
  }, [])
  const mount = visible || focused || a.id === focusAnnId
  return (
    <div
      ref={hostRef}
      style={mount
        ? undefined
        : { height: heightRef.current || 36 }}
      onFocusCapture={() => setFocused(true)}
      onBlurCapture={() => setFocused(false)}
    >
      {mount && (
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
      )}
    </div>
  )
}
