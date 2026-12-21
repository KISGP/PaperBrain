import { currentMarkdown, setMarkdownContent } from '@renderer/components/widget/markdown-input/content'
import { createMarkdownEditorExtensions } from '@renderer/components/widget/markdown-input/extensions'
import { FindPanel } from '@renderer/components/widget/markdown-input/FindPanel'
import { handleFootnoteClick } from '@renderer/components/widget/markdown-input/hyperlink'
import { clipboardHasImage, handlePastedImage, installBrokenImagePlaceholders } from '@renderer/components/widget/markdown-input/images'
import { FloatingToolbar, ToolbarRow } from '@renderer/components/widget/markdown-input/MarkdownToolbar'
import { normalizeInitialMathSelection } from '@renderer/components/widget/markdown-input/math'
import { PaperReferenceEditor } from '@renderer/components/widget/markdown-input/PaperReferenceEditor'
import { TableContextMenu, type TableMenuState } from '@renderer/components/widget/markdown-input/TableContextMenu'
import { type MarkdownZoomOptions } from '@renderer/components/widget/markdown-input/zoom'
import { cn } from '@renderer/lib/cn'
import { logger } from '@renderer/lib/logger'
import { useMdImagePasteMode } from '@renderer/lib/mdImagePaste'
import { EMPTY_MD_SHORTCUT_DIFF, type MdShortcutDiff, normalizeMdShortcutDiff } from '@renderer/lib/mdShortcuts'
import { readMdToolbarPinned, writeMdToolbarPinned } from '@renderer/lib/mdToolbarPref'
import { queryClient } from '@renderer/lib/queryClient'
import { type MdImagePasteMode, type Settings } from '@shared/types'
import { type TableOfContentDataItem } from '@tiptap/extension-table-of-contents'
import { Slice } from '@tiptap/pm/model'
import { TextSelection } from '@tiptap/pm/state'
import { type Editor, EditorContent, useEditor } from '@tiptap/react'
import { useEffect, useMemo, useRef, useState } from 'react'
import toast from 'react-hot-toast'

interface Props {
  /** markdown 源（外部持有；编辑器未聚焦时跟随外部变更同步） */
  value: string
  /** 外部文档刷新序号；变化时允许在编辑器聚焦状态替换内容。 */
  externalRevision?: number
  /** 图片附件解析所用论文 id（阅读窗打开论文附件时传入） */
  paperId?: string
  /** 当前编辑内容所在的附件相对路径；无实体文件时以附件根目录为基准。 */
  documentName?: string
  /** 是否允许在此处插入或替换图片（同时决定粘贴与图片工具条）；评论编辑器关闭。 */
  imageEditing?: boolean
  placeholder?: string
  /** 挂载后自动聚焦并置光标于末尾 */
  autoFocus?: boolean
  /** 内容变化（实时，markdown 字符串） */
  onChange?: (md: string) => void
  /** 失焦（带最终内容） */
  onBlur?: (md: string) => void
  /** 容器类名（外框样式，如边框/圆角） */
  className?: string
  /** 追加到 ProseMirror 根元素的内层类名（如内边距）——放在根上，点击 padding 也能就近定位光标 */
  contentClassName?: string
  // 初始选区命中块级公式时保持排版态，点击公式仍进入源码编辑。
  avoidInitialMathSourceEdit?: boolean
  /** Esc 还原为外部 value 并失焦（默认开启）；宿主自管 Esc 关闭语义（如弹窗）时传 false 放行按键 */
  escRevert?: boolean
  /** 整页文档编辑模式（笔记）：格式栏（行内样式/颜色/高亮/上下标/插入面板）+ 表格右键浮层 + 查找替换；非 md 原生结构以 HTML 持久化 */
  doc?: boolean
  /** 是否显示文档格式栏和查找工具，默认显示。 */
  showDocumentTools?: boolean
  /** 内容加载完成后通知宿主，供布局变化时恢复编辑焦点。 */
  onEditorReady?: (editor: Editor) => void
  /** 在阅读窗笔记中启用本地论文引用。 */
  paperReferences?: boolean
  /** 目录侧边栏展开态（按钮簇的目录开关是外控按钮，本体由调用方渲染） */
  tocOpen?: boolean
  /** 目录侧边栏开关（doc 模式传入） */
  onToggleToc?: () => void
  /** 目录锚点上行（TOC 扩展 onUpdate 推送，随文档变化持续触发） */
  onTocChange?: (toc: TableOfContentDataItem[]) => void
  /** 阅读窗传入时启用缩放扩展。 */
  zoom?: MarkdownZoomOptions
}

/**
 * @description md 编辑器本体：以最终键位 diff 一次性创建（MarkdownInput 读完配置后才挂载本组件）。
 */
function MarkdownInputCore({
  value,
  externalRevision,
  paperId,
  documentName,
  imageEditing = true,
  placeholder,
  autoFocus,
  onChange,
  onBlur,
  className,
  contentClassName,
  avoidInitialMathSourceEdit,
  escRevert,
  doc,
  showDocumentTools = true,
  onEditorReady,
  paperReferences,
  tocOpen,
  onToggleToc,
  onTocChange,
  zoom,
  mdDiff,
  mdImagePasteMode,
}: Props & { mdDiff: MdShortcutDiff, mdImagePasteMode: MdImagePasteMode }) {
  const focusedRef = useRef(false)
  const externalRevisionRef = useRef(externalRevision)
  // 格式栏常驻态：挂载时读偏好，图钉钮与设置页开关双写 localStorage（改动对新打开的编辑器生效）
  const [pinned, setPinned] = useState(readMdToolbarPinned)
  const togglePinned = () => {
    const next = !pinned
    setPinned(next)
    writeMdToolbarPinned(next)
  }
  // 查找面板开关（工具栏查找钮与查找快捷键共用；关闭清搜索并回焦编辑器）
  const [findOpen, setFindOpen] = useState(false)
  if (!showDocumentTools && findOpen)
    setFindOpen(false)
  const [tableMenu, setTableMenu] = useState<TableMenuState | null>(null)
  /**
   * 每渲染同步的「最新闭包/开态」集合：编辑器创建时绑定的扩展闭包统一经此读现值——
   *  新增绑定项只需在集合里登记一项（漏登即陈旧闭包 bug）；卸载置空防误触。
   */
  const latestRef = useRef<{
    onTocChange: typeof onTocChange
    findOpen: boolean
    toggleFind: (() => void) | null
    onTocToggle: () => void
    tableMenuOpen: boolean
    imagePasteMode: MdImagePasteMode
    imageEditing: boolean
    paperId?: string
    documentName?: string
    zoom?: MarkdownZoomOptions
    showDocumentTools: boolean
  }>({
    onTocChange,
    zoom,
    findOpen: false,
    toggleFind: null,
    onTocToggle: () => {},
    tableMenuOpen: false,
    imagePasteMode: mdImagePasteMode,
    imageEditing,
    paperId,
    documentName,
    showDocumentTools,
  })
  latestRef.current.onTocChange = onTocChange
  latestRef.current.findOpen = findOpen
  latestRef.current.onTocToggle = () => {
    if (showDocumentTools)
      onToggleToc?.()
  }
  latestRef.current.showDocumentTools = showDocumentTools
  latestRef.current.tableMenuOpen = tableMenu !== null
  latestRef.current.imagePasteMode = mdImagePasteMode
  latestRef.current.imageEditing = imageEditing
  latestRef.current.paperId = paperId
  latestRef.current.documentName = documentName
  latestRef.current.zoom = zoom
  const editorRef = useRef<Editor | null>(null)
  useEffect(() => {
    const latest = latestRef.current
    return () => {
      latest.toggleFind = null
    }
  }, [])
  const extensions = useMemo(() => createMarkdownEditorExtensions({
    mode: doc ? 'document' : 'standard',
    getEditor: () => editorRef.current,
    getImageContext: () => latestRef.current,
    imageEditing,
    placeholder,
    mdDiff,
    onFindToggle: () => latestRef.current.toggleFind?.(),
    onTocToggle: () => latestRef.current.onTocToggle(),
    onTocChange: data => latestRef.current.onTocChange?.(data),
    zoom: zoom
      ? {
          onZoom: update => latestRef.current.zoom?.onZoom(update),
          isEnabled: () => latestRef.current.zoom?.isEnabled?.() ?? !!latestRef.current.zoom,
        }
      : undefined,
  }), [
    doc,
    imageEditing,
    placeholder,
    mdDiff,
    zoom,
  ])
  const editor = useEditor({
    extensions,
    content: '',
    onCreate: ({ editor }) => {
      setMarkdownContent(editor, value || '', paperId ?? '', documentName ?? '')
      onEditorReady?.(editor)
    },
    onMount: ({ editor }) => {
      if (avoidInitialMathSourceEdit)
        normalizeInitialMathSelection(editor)
    },
    editorProps: {
      attributes: {
        class: `md-preview outline-none ${contentClassName ?? ''}`,
        spellcheck: 'false',
      },
      handlePaste: (view, event) => {
        if (
          editor
          && !latestRef.current.imageEditing
          && event.clipboardData
          && clipboardHasImage(event.clipboardData)
        ) {
          event.preventDefault()
          toast.error('此处不支持粘贴图片')
          return true
        }
        if (editor && handlePastedImage(editor, event, latestRef.current))
          return true
        const text = event.clipboardData?.getData('text/plain') ?? ''
        const markdown = editor?.markdown
        if (!markdown || (!text.includes('$') && !text.includes('\\(') && !text.includes('\\['))) {
          return false
        }

        try {
          const pastedDoc = view.state.schema.nodeFromJSON(
            markdown.parse(text),
          )
          let hasMath = false
          pastedDoc.descendants((node) => {
            if (
              node.type.name === 'math_inline'
              || node.type.name === 'math_display'
            ) {
              hasMath = true
            }
          })
          if (!hasMath)
            return false

          const slice = Slice.maxOpen(pastedDoc.content)
          view.dispatch(
            view.state.tr
              .replaceSelection(slice)
              .scrollIntoView(),
          )
          return true
        }
        catch (error) {
          logger().warn(
            '解析粘贴的 Markdown 失败:',
            error instanceof Error
              ? error.message
              : String(error),
          )
          return false
        }
      },
      handleDOMEvents: {
        focus: () => {
          focusedRef.current = true
          return false
        },
        blur: () => {
          focusedRef.current = false
          return false
        },
        // 仅表格内右键接管：光标落到落点单元格供行/列命令定位，其余区域交还系统右键菜单
        contextmenu: (view, event) => {
          if (!doc)
            return false
          const found = view.posAtCoords({
            left: event.clientX,
            top: event.clientY,
          })
          if (!found || found.pos < 0)
            return false
          const $pos = view.state.doc.resolve(found.pos)
          let inTable = false
          for (let d = $pos.depth; d > 0; d -= 1) {
            if ($pos.node(d).type.name === 'table') {
              inTable = true
              break
            }
          }
          if (!inTable)
            return false
          event.preventDefault()
          event.stopPropagation()
          view.dispatch(view.state.tr.setSelection(TextSelection.near($pos)))
          setTableMenu({ x: event.clientX, y: event.clientY })
          return true
        },
      },
      handleClick: (view, _pos, event) => {
        // 点击编辑器根元素本身（块间空隙 / 内容下方）：光标就近落到最近文本位置，
        // 而不是「无处落点」。外部（卡片空白处）的点击由调用方决定聚焦策略。
        if (event.target !== view.dom)
          return false
        const found = view.posAtCoords({
          left: event.clientX,
          top: event.clientY,
        })
        if (!found || found.pos < 0)
          return false
        const $pos = view.state.doc.resolve(found.pos)
        view.dispatch(view.state.tr.setSelection(TextSelection.near($pos, 1)))
        return true
      },
      handleKeyDown: (view, event) => {
        if (event.key !== 'Escape')
          return false
        // Esc 优先关浮层（右键菜单经 window 捕获截停自关，走不到这里）；随后还原为外部持有的 value（未保存的输入丢弃）并失焦
        if (latestRef.current.tableMenuOpen) {
          setTableMenu(null)
          return true
        }
        if (escRevert === false && latestRef.current.findOpen) {
          editor?.commands.clearSearch()
          setFindOpen(false)
          return true
        }
        // escRevert=false 时 Esc 不消费不还原，交宿主按关闭语义处理
        if (escRevert === false)
          return false
        if (editor)
          setMarkdownContent(editor, value || '', paperId ?? '', documentName ?? '')
        if (editor && avoidInitialMathSourceEdit)
          normalizeInitialMathSelection(editor)
        editor?.commands.blur()
        return true
      },
    },
    onUpdate: ({ editor }) => {
      const latest = latestRef.current
      onChange?.(currentMarkdown(editor, latest.paperId ?? '', latest.documentName ?? ''))
    },
    onBlur: ({ editor }) => {
      const latest = latestRef.current
      onBlur?.(currentMarkdown(editor, latest.paperId ?? '', latest.documentName ?? ''))
    },
  })
  editorRef.current = editor
  useEffect(() => {
    if (!editor)
      return
    return installBrokenImagePlaceholders(editor, () => latestRef.current)
  }, [editor])
  // editor 定义后同步 toggleFind 闭包(使用 editor 命令;早于任何交互执行)
  latestRef.current.toggleFind = () => {
    if (!latestRef.current.showDocumentTools)
      return
    if (latestRef.current.findOpen) {
      setFindOpen(false)
      editor?.commands.clearSearch()
      editor?.commands.focus()
    }
    else {
      setFindOpen(true)
    }
  }

  useEffect(() => {
    if (doc && !showDocumentTools)
      editor?.commands.clearSearch()
  }, [doc, editor, showDocumentTools])

  useEffect(() => {
    if (editor && autoFocus) {
      editor.commands.focus('end')
    }
  }, [autoFocus, editor])

  // 外部文档刷新可覆盖聚焦中的编辑器；普通 value 更新仍避免打断用户输入。
  useEffect(() => {
    if (!editor)
      return
    const forceSync = externalRevision !== externalRevisionRef.current
    externalRevisionRef.current = externalRevision
    if (focusedRef.current && !forceSync)
      return
    const current = currentMarkdown(editor, paperId ?? '', documentName ?? '')
    const next = value || ''
    // 空文档序列化可能产出空白串，按 trim 后比较
    if (current.trim() === next.trim())
      return
    setMarkdownContent(editor, next, paperId ?? '', documentName ?? '')
    if (avoidInitialMathSourceEdit)
      normalizeInitialMathSelection(editor)
  }, [
    value,
    editor,
    avoidInitialMathSourceEdit,
    externalRevision,
    paperId,
    documentName,
  ])

  return (
    <>
      {/* 常驻工具栏：吸顶随滚动，h-10 与目录头部同高保持横线对齐（选字浮条在常驻态停用） */}
      {doc && showDocumentTools && editor && pinned
        ? (
            <div className="sticky top-0 z-20 h-10 border-b border-hairline bg-panel">
              <div className="mx-auto flex size-full max-w-215 items-center justify-center px-14">
                <ToolbarRow
                  editor={editor}
                  variant="dock"
                  pinned={pinned}
                  onTogglePinned={togglePinned}
                  tocOpen={!!tocOpen}
                  onToggleToc={onToggleToc ?? (() => {})}
                  findOpen={findOpen}
                  onToggleFind={() => latestRef.current.toggleFind?.()}
                />
              </div>
            </div>
          )
        : null}
      {/* 查找替换浮条：零高 sticky 包裹层（贴顶跟随、不占流不推正文），钉住时贴工具栏下方；须在正文之前才始终吸顶 */}
      {doc && showDocumentTools && editor && findOpen
        ? (
            <div className={cn('sticky z-30 h-0', pinned ? 'top-10' : 'top-0')}>
              <div className="mx-auto flex w-full max-w-215 justify-end px-14 pt-2">
                <FindPanel editor={editor} onClose={() => setFindOpen(false)} />
              </div>
            </div>
          )
        : null}
      {paperReferences
        ? (
            <PaperReferenceEditor editor={editor}>
              <EditorContent editor={editor} className={className} onClickCapture={handleFootnoteClick} />
            </PaperReferenceEditor>
          )
        : <EditorContent editor={editor} className={className} onClickCapture={handleFootnoteClick} />}
      {doc && showDocumentTools && editor && !pinned
        ? (
            <FloatingToolbar
              editor={editor}
              pinned={pinned}
              onTogglePinned={togglePinned}
              tocOpen={!!tocOpen}
              onToggleToc={onToggleToc ?? (() => {})}
              findOpen={findOpen}
              onToggleFind={() => latestRef.current.toggleFind?.()}
            />
          )
        : null}
      {tableMenu
        ? (
            <TableContextMenu
              editor={editor}
              pos={tableMenu}
              onClose={() => setTableMenu(null)}
            />
          )
        : null}
    </>
  )
}

/**
 * @description md 编辑器入口：先读键位配置再挂载本体——编辑器只按最终键位创建一次；useEditor 传 deps 会走销毁重建分支且不再刷新 options 闭包，故不做挂载后重建。
 */
export function MarkdownInput(props: Props) {
  const cachedConfigState = queryClient.getQueryState<Settings>(['config'])
  const cachedConfig = cachedConfigState
    && !cachedConfigState.isInvalidated
    ? cachedConfigState.data
    : undefined
  const [mdDiff, setMdDiff] = useState<MdShortcutDiff | null>(() => cachedConfig
    ? normalizeMdShortcutDiff(cachedConfig.mdShortcuts)
    : null)
  const mdImagePasteMode = useMdImagePasteMode()
  useEffect(() => {
    if (mdDiff !== null)
      return
    let cancelled = false
    void queryClient.fetchQuery({
      queryKey: ['config'],
      queryFn: () => window.api.getConfig(),
      staleTime: 30_000,
    }).then((settings) => {
      if (!cancelled)
        setMdDiff(normalizeMdShortcutDiff(settings.mdShortcuts))
    }).catch((error: unknown) => {
      logger().error(
        '[md-shortcuts] 读取配置失败，按默认键位',
        error instanceof Error
          ? error.stack
          : String(error),
      )
      if (!cancelled)
        setMdDiff(EMPTY_MD_SHORTCUT_DIFF)
    })
    return () => {
      cancelled = true
    }
  }, [mdDiff])
  if (mdDiff === null)
    return null
  return <MarkdownInputCore {...props} mdDiff={mdDiff} mdImagePasteMode={mdImagePasteMode} />
}
