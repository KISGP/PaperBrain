import { currentMarkdown, setMarkdownContent } from '@renderer/components/widget/markdown-input/content'
import { createMarkdownEditorExtensions } from '@renderer/components/widget/markdown-input/extensions'
import { handleFootnoteClick } from '@renderer/components/widget/markdown-input/hyperlink'
import { handlePastedImage, installBrokenImagePlaceholders, type MarkdownImageContext } from '@renderer/components/widget/markdown-input/images'
import { installCardImageControls } from '@renderer/lib/markdownImageControls'
import { useMdImagePasteMode } from '@renderer/lib/mdImagePaste'
import { type Editor, EditorContent, useEditor } from '@tiptap/react'
import { useEffect, useMemo, useRef } from 'react'

/**
 * @description 白板卡片使用的轻量 Markdown 编辑器属性。
 */
interface MarkdownCardInputProps {
  value: string
  paperId: string
  documentName: string
  editable: boolean
  initialFocus?: { clientX: number, clientY: number, scrollTop: number }
  onChange: (markdown: string) => void
  className?: string
  contentClassName?: string
}

/**
 * @description 为白板卡片创建常驻的 Markdown 编辑器，并按需切换只读状态。
 * @param props 卡片内容、论文附件路径、编辑状态与初始光标位置。
 */
export function MarkdownCardInput({
  value,
  paperId,
  documentName,
  editable,
  initialFocus,
  onChange,
  className,
  contentClassName,
}: MarkdownCardInputProps) {
  const scrollRef = useRef<HTMLDivElement>(null)
  const onChangeRef = useRef(onChange)
  const editableRef = useRef(editable)
  const imagePasteMode = useMdImagePasteMode()
  const imageContextRef = useRef<MarkdownImageContext>({
    imagePasteMode,
    paperId,
    documentName,
    imageEditing: true,
  })
  imageContextRef.current = {
    imagePasteMode,
    paperId,
    documentName,
    imageEditing: true,
  }
  const focusRequestRef = useRef<typeof initialFocus>(null)
  onChangeRef.current = onChange
  editableRef.current = editable
  const editorRef = useRef<Editor | null>(null)
  const extensions = useMemo(() => createMarkdownEditorExtensions({
    mode: 'card',
    getEditor: () => editorRef.current,
    getImageContext: () => imageContextRef.current,
  }), [])
  const editor = useEditor({
    extensions,
    content: '',
    editable: false,
    onCreate: ({ editor }) => setMarkdownContent(editor, value || '', paperId, documentName),
    editorProps: {
      attributes: {
        class: `md-preview outline-none ${contentClassName ?? ''}`,
        spellcheck: 'false',
      },
      handlePaste: (_view, event) => {
        if (!editableRef.current)
          return false
        const currentEditor = editorRef.current
        return currentEditor
          ? handlePastedImage(currentEditor, event, {
              ...imageContextRef.current,
              isStillEditable: () => editableRef.current,
            })
          : false
      },
    },
    onUpdate: ({ editor }) => {
      const context = imageContextRef.current
      onChangeRef.current(currentMarkdown(editor, context.paperId ?? '', context.documentName ?? ''))
    },
  }, [])
  editorRef.current = editor

  useEffect(() => {
    const root = scrollRef.current
    if (root && editable)
      return installCardImageControls(root)
  }, [editable, imagePasteMode])

  useEffect(() => {
    if (!editor)
      return
    return installBrokenImagePlaceholders(editor, () => imageContextRef.current)
  }, [editor])

  useEffect(() => {
    if (!editor)
      return
    editor.setEditable(editable, false)
    if (!editable) {
      focusRequestRef.current = null
      return
    }
    if (!initialFocus || focusRequestRef.current === initialFocus)
      return
    if (scrollRef.current)
      scrollRef.current.scrollTop = initialFocus.scrollTop
    const position = editor.view.posAtCoords({
      left: initialFocus.clientX,
      top: initialFocus.clientY,
    })
    if (position)
      editor.commands.setTextSelection(position.pos)
    editor.commands.focus()
    focusRequestRef.current = initialFocus
  }, [editable, editor, initialFocus])

  useEffect(() => {
    if (!editor || editable)
      return
    const next = value || ''
    if (currentMarkdown(editor, paperId, documentName).trim() !== next.trim())
      setMarkdownContent(editor, next, paperId, documentName)
  }, [
    editable,
    editor,
    value,
    paperId,
    documentName,
  ])

  return (
    <div ref={scrollRef} className={className}>
      <EditorContent editor={editor} className="min-h-full" onClickCapture={handleFootnoteClick} />
    </div>
  )
}
