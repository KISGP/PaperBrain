import { useMdImagePasteMode } from '@renderer/features/markdown/hooks/useMdImagePasteMode'
import { currentMarkdown, setMarkdownContent } from '@renderer/features/markdown/tiptap/content'
import { createMarkdownEditorExtensions } from '@renderer/features/markdown/tiptap/extensions'
import { handleFootnoteClick } from '@renderer/features/markdown/tiptap/hyperlink'
import { installBrokenImagePlaceholders, type MarkdownImageContext } from '@renderer/features/markdown/tiptap/images'
import { installCardImageControls } from '@renderer/features/markdown/tiptap/markdownImageControls'
import { clampMarkdownZoom, markdownWheelZoomFactor, type MarkdownZoomOptions, stepMarkdownZoom } from '@renderer/features/markdown/tiptap/zoom'
import { cn } from '@renderer/lib/cn'
import { MarkdownCardInput as skin } from '@renderer/themes/parts/markdown'
import { type TableOfContentDataItem } from '@tiptap/extension-table-of-contents'
import { type Editor, EditorContent, useEditor } from '@tiptap/react'
import { Minimize2 } from 'lucide-react'
import { type CSSProperties, type KeyboardEvent, type RefObject, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { MarkdownInput } from './MarkdownInput'
import { MarkdownWordCount } from './MarkdownWordCount'
import { MarkdownZoomControls } from './MarkdownZoomControls'

/**
 * @description 白板卡片的 Markdown 内容与放大布局。
 */
interface MarkdownCardInputProps {
  value: string
  paperId: string
  documentName: string
  cardId: string
  editable: boolean
  initialFocus?: { clientX: number, clientY: number, scrollTop: number }
  expanded?: boolean
  overlayHost?: RefObject<HTMLDivElement | null>
  onCollapse?: () => void
  onChange: (markdown: string) => void
  className?: string
  contentClassName?: string
}

// 倍率仅在当前渲染进程内保留，卡片卸载后再次全屏仍可恢复。
const cardZoomMemory = new Map<string, number>()

function MarkdownCardPreview({ value, paperId, documentName, className, contentClassName }: MarkdownCardInputProps) {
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
        class: `md-preview ${skin.class} ${contentClassName ?? ''}`,
        spellcheck: 'false',
      },
    },
  }, [])
  editorRef.current = editor

  useEffect(() => {
    if (editor)
      return installBrokenImagePlaceholders(editor, () => imageContextRef.current)
  }, [editor])

  useEffect(() => {
    if (editor && currentMarkdown(editor, paperId, documentName).trim() !== value.trim())
      setMarkdownContent(editor, value, paperId, documentName)
  }, [editor, value, paperId, documentName])

  return (
    <div className={className}>
      <EditorContent editor={editor} className="min-h-full" onClickCapture={handleFootnoteClick} />
    </div>
  )
}

function EditableMarkdownCard({
  value,
  paperId,
  documentName,
  cardId,
  editable,
  initialFocus,
  expanded = false,
  overlayHost,
  onCollapse,
  onChange,
  className,
  contentClassName,
}: MarkdownCardInputProps) {
  const inlineRef = useRef<HTMLDivElement>(null)
  const expandedRef = useRef<HTMLDivElement>(null)
  const editorRef = useRef<Editor | null>(null)
  const [countEditor, setCountEditor] = useState<Editor | null>(null)
  const expandedStateRef = useRef(expanded)
  expandedStateRef.current = expanded
  const [tocOpen, setTocOpen] = useState(false)
  const [toc, setToc] = useState<TableOfContentDataItem[]>([])
  const zoomKey = JSON.stringify([paperId, documentName, cardId])
  const [zoomState, setZoomState] = useState(() => ({
    expanded,
    key: zoomKey,
    scale: expanded
      ? cardZoomMemory.get(zoomKey) ?? 1
      : 1,
  }))
  if (zoomState.expanded !== expanded || zoomState.key !== zoomKey) {
    setZoomState({
      expanded,
      key: zoomKey,
      scale: expanded
        ? cardZoomMemory.get(zoomKey) ?? 1
        : 1,
    })
  }
  const zoomScale = expanded && zoomState.expanded && zoomState.key === zoomKey
    ? zoomState.scale
    : 1
  const updateZoom = useCallback<MarkdownZoomOptions['onZoom']>((update) => {
    if (!expandedStateRef.current)
      return
    const nextScale = update(cardZoomMemory.get(zoomKey) ?? 1)
    if (!Number.isFinite(nextScale))
      return
    const scale = clampMarkdownZoom(nextScale)
    cardZoomMemory.set(zoomKey, scale)
    setZoomState({ expanded: true, key: zoomKey, scale })
  }, [zoomKey])
  const zoomOptions = useMemo(() => ({
    onZoom: updateZoom,
    isEnabled: () => expandedStateRef.current,
  }), [updateZoom])
  // 编辑器始终挂载在同一容器，移动容器可保留选区和编辑历史。
  const [editorHost] = useState(() => document.createElement('div'))

  useLayoutEffect(() => {
    const target = expanded ? expandedRef.current : inlineRef.current
    if (!target)
      return
    target.appendChild(editorHost)
    const cleanup = expanded
      ? undefined
      : installCardImageControls(target)
    if (editable)
      editorRef.current?.view.focus()
    else
      editorRef.current?.commands.blur()
    return cleanup
  }, [editorHost, editable, expanded])

  useEffect(() => () => editorHost.remove(), [editorHost])

  useLayoutEffect(() => {
    const container = expandedRef.current
    if (!expanded || !container)
      return
    const handleWheel = (event: WheelEvent) => {
      if (event.defaultPrevented)
        return
      const factor = markdownWheelZoomFactor(event)
      if (factor === null)
        return
      event.preventDefault()
      event.stopPropagation()
      if (factor !== 1)
        updateZoom(scale => scale * factor)
    }
    container.addEventListener('wheel', handleWheel, { passive: false })
    return () => container.removeEventListener('wheel', handleWheel)
  }, [expanded, updateZoom])

  const stepZoom = (direction: 1 | -1) => {
    const editor = editorRef.current
    if (editor && !editor.isDestroyed) {
      if (direction === 1)
        editor.commands.zoomMarkdownIn()
      else
        editor.commands.zoomMarkdownOut()
      return
    }
    updateZoom(scale => stepMarkdownZoom(scale, direction))
  }

  const handleEditorReady = useCallback((editor: Editor) => {
    editorRef.current = editor
    editor.setEditable(editable)
    setCountEditor(editor)
    if (initialFocus && !expandedStateRef.current) {
      if (inlineRef.current)
        inlineRef.current.scrollTop = initialFocus.scrollTop
      const position = editor.view.posAtCoords({ left: initialFocus.clientX, top: initialFocus.clientY })
      if (position)
        editor.commands.setTextSelection(position.pos)
      editor.commands.focus(undefined, { scrollIntoView: false })
    }
    else {
      editor.commands.focus('end')
    }
  }, [editable, initialFocus])

  useEffect(() => {
    const editor = editorRef.current
    if (editor && !editor.isDestroyed)
      editor.setEditable(editable)
  }, [countEditor, editable])

  const jumpToHeading = (index: number) => {
    const container = expandedRef.current
    if (!container)
      return
    const headings = Array.from(container.querySelectorAll('h1, h2, h3')).filter(heading => !!heading.textContent)
    const heading = headings[index]
    if (heading)
      container.scrollTop += heading.getBoundingClientRect().top - container.getBoundingClientRect().top
  }

  const handleExpandedKeyDown = (event: KeyboardEvent) => {
    if (!expanded || event.key !== 'Escape' || event.nativeEvent.isComposing)
      return
    event.stopPropagation()
    if (!event.defaultPrevented) {
      event.preventDefault()
      onCollapse?.()
    }
  }

  return (
    <>
      <div className={expanded ? 'hidden' : 'flex h-full min-h-0 flex-col'}>
        <div ref={inlineRef} className={cn(className, 'min-h-0 flex-1')} />
        {editable && !expanded && countEditor && !countEditor.isDestroyed && (
          <div className={cn('flex flex-none justify-end', skin.divBorderT)}>
            <MarkdownWordCount editor={countEditor} />
          </div>
        )}
      </div>
      {expanded && overlayHost?.current && createPortal(
        <div
          role="region"
          aria-label="放大卡片编辑区"
          className={cn('absolute inset-0 z-30 flex min-h-0 flex-col', skin.panel)}
          onKeyDown={handleExpandedKeyDown}
          onPointerDown={event => event.stopPropagation()}
          onClick={event => event.stopPropagation()}
        >
          <div className={cn('flex h-10 flex-none items-center justify-between', skin.divBorderB)}>
            <span className={skin.secondary}>卡片编辑</span>
            <button
              type="button"
              title="收起编辑区（Esc）"
              aria-label="收起编辑区"
              className={cn('grid cursor-pointer place-items-center', skin.button)}
              onMouseDown={event => event.preventDefault()}
              onClick={onCollapse}
            >
              <Minimize2 size={16} />
            </button>
          </div>
          <div className="flex min-h-0 flex-1">
            {tocOpen && (
              <aside className={cn('flex w-60 flex-none flex-col', skin.aside)}>
                <div className={cn('flex h-10 flex-none items-center', skin.divBorderB2)}>目录</div>
                <div className={cn('min-h-0 flex-1 overflow-y-auto', skin.container)}>
                  {toc.length
                    ? toc.map((item, index) => (
                        <button
                          key={item.id}
                          type="button"
                          className={cn('block w-full cursor-pointer text-left', skin.action)}
                          style={{ paddingLeft: 12 + (Math.min(item.originalLevel, 3) - 1) * 14 }}
                          onClick={() => jumpToHeading(index)}
                        >
                          {item.textContent || '（无题）'}
                        </button>
                      ))
                    : <div className={skin.hint}>暂无标题</div>}
                </div>
              </aside>
            )}
            <div
              ref={expandedRef}
              className="min-h-0 min-w-0 flex-1 overflow-y-auto"
              style={{ '--md-note-zoom': zoomScale } as CSSProperties}
            />
          </div>
          <div className={cn('flex flex-none items-center', skin.divBorderT2)}>
            <div className={cn('flex items-center', skin.container2)}>
              {countEditor && !countEditor.isDestroyed && <MarkdownWordCount editor={countEditor} />}
              <MarkdownZoomControls scale={zoomScale} onStep={stepZoom} />
            </div>
          </div>
        </div>,
        overlayHost.current,
      )}
      {createPortal(
        <div
          className="min-h-full"
          onKeyDown={handleExpandedKeyDown}
          onPointerDown={expanded
            ? event => event.stopPropagation()
            : undefined}
          onClick={expanded
            ? event => event.stopPropagation()
            : undefined}
        >
          <MarkdownInput
            value={value}
            paperId={paperId}
            documentName={documentName}
            doc
            paperReferences
            escRevert={false}
            showDocumentTools={expanded}
            zoom={zoomOptions}
            className="min-h-full"
            contentClassName={expanded
              ? `md-note-page max-w-[53.75rem] ${skin.MarkdownInput}`
              : contentClassName}
            tocOpen={tocOpen}
            onToggleToc={() => setTocOpen(open => !open)}
            onTocChange={setToc}
            onEditorReady={handleEditorReady}
            onChange={onChange}
          />
        </div>,
        editorHost,
      )}
    </>
  )
}

/**
 * @description 在卡片内和放大布局中编辑同一份 Markdown，预览时使用轻量编辑器。
 * @param props 卡片内容、附件路径与布局状态。
 */
export function MarkdownCardInput(props: MarkdownCardInputProps) {
  const [hasEdited, setHasEdited] = useState(props.editable)
  if (props.editable && !hasEdited)
    setHasEdited(true)

  if (!hasEdited)
    return <MarkdownCardPreview {...props} />

  return <EditableMarkdownCard {...props} />
}
