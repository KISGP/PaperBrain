import { MarkdownInput } from '@renderer/features/markdown/components/MarkdownInput'
import { CardComment as skin } from '@renderer/themes/parts/annotations'
import { type Annotation } from '@shared/types'
import { type Editor } from '@tiptap/core'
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
  const editorRef = useRef<Editor | null>(null)
  const [visible, setVisible] = useState(false)
  const [focused, setFocused] = useState(false)
  const [hasMountedEditor, setHasMountedEditor] = useState(false)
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
  if (mount && !hasMountedEditor)
    setHasMountedEditor(true)
  useEffect(() => {
    if (!mount && editorRef.current && !editorRef.current.isDestroyed)
      editorRef.current.commands.blur()
  }, [mount])
  return (
    <div
      ref={hostRef}
      style={mount
        ? undefined
        : { height: heightRef.current || 36 }}
      onFocusCapture={() => setFocused(true)}
      onBlurCapture={() => setFocused(false)}
    >
      {(mount || hasMountedEditor) && (
        <div className={mount ? 'contents' : 'hidden'}>
          <MarkdownInput
            value={a.comment || ''}
            paperId={paperId}
            imageEditing={false}
            placeholder="添加评论…"
            autoFocus={!a.comment?.trim() && a.id === focusAnnId}
            contentClassName={`annotation-comment ${skin.MarkdownInput}`}
            avoidInitialMathSourceEdit
            onEditorReady={(editor) => { editorRef.current = editor }}
            onBlur={md => onSave(a.id, md)}
          />
        </div>
      )}
    </div>
  )
}
