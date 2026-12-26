/**
 * @description 阅读窗 Markdown 笔记标签：排版与源码编辑共用同一份 Markdown 文本。
 * 自动保存：输入防抖 800ms 写盘，失焦/切走（view 隐藏）即时 flush；写失败 toast + 日志。
 * 目录侧边栏（左缘，挤压式动效与 PDF 侧栏同一套）；不挂 PDF worker、批注与阅读进度采集。
 */

import { DiffEditor } from '@monaco-editor/react'
import { Button } from '@renderer/components/ui/Button'
import DocumentRecovery from '@renderer/components/widget/DocumentRecovery'
import ErrorBoundary from '@renderer/components/widget/ErrorBoundary'
import { MarkdownInput } from '@renderer/components/widget/markdown-input'
import { MarkdownWordCount } from '@renderer/components/widget/markdown-input/MarkdownWordCount'
import { MarkdownZoomControls } from '@renderer/components/widget/markdown-input/MarkdownZoomControls'
import { clampMarkdownZoom, markdownWheelZoomFactor, type MarkdownZoomOptions, stepMarkdownZoom } from '@renderer/components/widget/markdown-input/zoom'
import ReaderLoading from '@renderer/features/reader/components/ReaderLoading'
import { cn } from '@renderer/lib/cn'
import { mergeDocument } from '@renderer/lib/documentMerge'
import { reportDocumentState, watchDocument } from '@renderer/lib/documentService'
import { logger } from '@renderer/lib/logger'
import { ensureMonacoConfigured } from '@renderer/lib/monaco'
import { isUiMotionReduced } from '@renderer/lib/motion'
import { type Editor } from '@tiptap/core'
import { type TableOfContentDataItem } from '@tiptap/extension-table-of-contents'
import gsap from 'gsap'
import { Code, Eye, FileWarning } from 'lucide-react'
import {
  type CSSProperties,
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import toast from 'react-hot-toast'

/**
 * @description Markdown 源码编辑器，仅在源码模式下加载。
 */
const MarkdownSourceEditor = lazy(() => import('@renderer/features/reader/components/MarkdownSourceEditor'))

/**
 * @description 输入停止到落盘的防抖间隔。
 */
const AUTOSAVE_MS = 800
/**
 * @description 笔记读取超过此时长后才显示加载提示。
 */
const LOADING_INDICATOR_DELAY_MS = 150
/**
 * @description 目录侧边栏定宽（gsap 动画目标宽度，内容不被挤压变形）。
 */
const TOC_W = 240

interface Props {
  /** 论文条目 id（附件夹定位） */
  paperId: string
  /** 附件夹内笔记文件名（.md/.markdown） */
  fileName: string
}

export default function ReaderMarkdown({ paperId, fileName }: Props) {
  const [status, setStatus] = useState<'loading' | 'ok' | 'error'>('loading')
  const [loadingVisibleFor, setLoadingVisibleFor] = useState<string | null>(null)
  const [error, setError] = useState('')
  // 当前磁盘版本：MarkdownInput 的外部 value（Esc 还原语义即「回到上次读到的文件」）
  const [value, setValue] = useState('')
  const [externalRevision, setExternalRevision] = useState(0)
  const [missing, setMissing] = useState(false)
  const missingRef = useRef(false)
  const [compare, setCompare] = useState(false)
  const [undoMerge, setUndoMerge] = useState<{ before: string, after: string } | null>(null)
  const [externalConflict, setExternalConflict] = useState<string | null>(null)
  const [sourceMode, setSourceMode] = useState(false)
  const [zoomState, setZoomState] = useState(() => ({ paperId, fileName, scale: 1 }))
  if (zoomState.paperId !== paperId || zoomState.fileName !== fileName)
    setZoomState({ paperId, fileName, scale: 1 })
  const zoomScale = zoomState.paperId === paperId && zoomState.fileName === fileName
    ? zoomState.scale
    : 1
  // 最新编辑内容与最近一次确认写盘的内容。
  const contentRef = useRef('')
  const persistedContentRef = useRef('')
  const dirtyRef = useRef(false)
  const savingRef = useRef(false)
  const diskRevisionRef = useRef(0)
  const diskReadSequenceRef = useRef(0)
  const externalConflictRef = useRef<string | null>(null)
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  // 目录侧边栏（按钮簇开关；锚点随文档持续上行）
  const [tocOpen, setTocOpen] = useState(false)
  const [toc, setToc] = useState<TableOfContentDataItem[]>([])
  const loadingKey = JSON.stringify([paperId, fileName])
  const sidebarRef = useRef<HTMLDivElement>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const richEditorRef = useRef<Editor | null>(null)
  const previousSourceModeRef = useRef(false)
  const [countEditor, setCountEditor] = useState<Editor | null>(null)
  useEffect(() => {
    if (status !== 'loading')
      return
    const timer = setTimeout(setLoadingVisibleFor, LOADING_INDICATOR_DELAY_MS, loadingKey)
    return () => clearTimeout(timer)
  }, [loadingKey, status])
  const handleEditorReady = useCallback((editor: Editor) => {
    richEditorRef.current = editor
    setCountEditor(editor)
  }, [])
  useEffect(() => {
    const editor = richEditorRef.current
    if (editor && !editor.isDestroyed) {
      if (sourceMode)
        editor.commands.blur()
      else if (previousSourceModeRef.current)
        editor.commands.focus()
    }
    previousSourceModeRef.current = sourceMode
  }, [sourceMode])

  /**
   * @description 目录跳转：按锚点序号去滚动容器实时查标题元素，再按视口几何直写 scrollTop。
   * 锚点对象里的 editor/dom/pos 快照不可信——重挂载时序下可能是已卸载编辑器实例
   * （实测点击报「editor view is not available」）；锚点只用作文档序清单，
   * 与实时 DOM 按序对齐（扩展只收非空标题，DOM 侧按同规则过滤）。
   */
  const jumpToc = useCallback(
    (index: number) => {
      try {
        const container = scrollRef.current
        if (!container)
          return
        const headings = Array.from(
          container.querySelectorAll('h1, h2, h3'),
        ).filter(h => !!h.textContent && h.textContent.length > 0)
        const target = headings[index]
        if (!target)
          return
        const top
          = target.getBoundingClientRect().top
            - container.getBoundingClientRect().top
            + container.scrollTop
        container.scrollTop = top
      }
      catch (e) {
        // 跳转失败不中断交互，但必须留痕（现场进日志）
        logger().warn(
          `[note] 目录跳转失败 ${fileName}: ${String((e as Error)?.message || e)}`,
        )
      }
    },
    [fileName],
  )

  const acceptDiskContent = useCallback((markdown: string) => {
    if (timerRef.current) {
      clearTimeout(timerRef.current)
      timerRef.current = null
    }
    diskRevisionRef.current += 1
    externalConflictRef.current = null
    setExternalConflict(null)
    persistedContentRef.current = markdown
    reportDocumentState(paperId, fileName, 'clean')
    dirtyRef.current = false
    setStatus('ok')
    if (contentRef.current === markdown)
      return
    contentRef.current = markdown
    setValue(markdown)
    setExternalRevision(revision => revision + 1)
  }, [paperId, fileName])

  const flushRef = useRef<() => void>(() => {})
  const reloadFromDisk = useCallback(() => {
    const revision = diskRevisionRef.current
    const sequence = ++diskReadSequenceRef.current
    void window.api
      .readText(paperId, fileName)
      .then((markdown) => {
        if (sequence !== diskReadSequenceRef.current || revision !== diskRevisionRef.current)
          return
        setStatus('ok')
        missingRef.current = false
        setMissing(false)
        if (markdown === persistedContentRef.current && externalConflictRef.current === null)
          return
        if (dirtyRef.current) {
          const before = contentRef.current
          const merged = mergeDocument(persistedContentRef.current, before, markdown)
          if (merged !== null) {
            acceptDiskContent(markdown)
            if (merged !== markdown) {
              setUndoMerge({ before, after: merged })
              contentRef.current = merged
              setValue(merged)
              dirtyRef.current = true
              reportDocumentState(paperId, fileName, 'dirty')
              timerRef.current = setTimeout(() => flushRef.current(), AUTOSAVE_MS)
            }
            return
          }
          externalConflictRef.current = markdown
          setExternalConflict(markdown)
          return
        }
        acceptDiskContent(markdown)
      })
      .catch((e) => {
        if (sequence !== diskReadSequenceRef.current)
          return
        const msg = String((e as Error)?.message || e)
        missingRef.current = true
        setMissing(true)
        logger().error(`[note] 外部文件更新读取失败 ${fileName}: ${msg}`)
        toast.error(`读取笔记更新失败：${msg}`)
      })
  }, [acceptDiskContent, fileName, paperId])

  const reloadFromDiskRef = useRef(reloadFromDisk)
  reloadFromDiskRef.current = reloadFromDisk

  // flush 与自身续延经 ref 解环（回调身份须稳定），声明在前、装配在后
  const pendingRef = useRef<Promise<void> | null>(null)

  /** 立即落盘（幂等）：无未保存内容或在写中则跳过；写完仍有新输入则续延一次 */
  const flush = useCallback(() => {
    if (timerRef.current) {
      clearTimeout(timerRef.current)
      timerRef.current = null
    }
    if (missingRef.current || !dirtyRef.current || savingRef.current || externalConflictRef.current !== null)
      return
    savingRef.current = true
    const markdown = contentRef.current
    const expectedContent = persistedContentRef.current
    const diskRevision = diskRevisionRef.current
    pendingRef.current = window.api
      .writeText(paperId, fileName, markdown, expectedContent)
      .then((result) => {
        if (!result.ok) {
          reloadFromDiskRef.current()
          return
        }
        if (diskRevisionRef.current === diskRevision) {
          persistedContentRef.current = markdown
          diskRevisionRef.current += 1
        }
        if (contentRef.current === markdown && persistedContentRef.current === markdown) {
          dirtyRef.current = false
          reportDocumentState(paperId, fileName, 'clean')
        }
      })
      .catch((e) => {
        const msg = String((e as Error)?.message || e)
        logger().error(`[note] 笔记保存失败 ${fileName}: ${msg}`)
        toast.error(`笔记保存失败：${msg}`)
      })
      .finally(() => {
        savingRef.current = false
        if (dirtyRef.current && !missingRef.current && externalConflictRef.current === null)
          timerRef.current = setTimeout(flushRef.current, AUTOSAVE_MS)
      })
  }, [fileName, paperId])
  flushRef.current = flush

  /** 输入防抖写盘 */
  const schedule = useCallback(() => {
    if (timerRef.current)
      clearTimeout(timerRef.current)
    timerRef.current = setTimeout(() => flushRef.current(), AUTOSAVE_MS)
  }, [])

  // 首次加载文件全文。
  useEffect(() => {
    if (dirtyRef.current) {
      reportDocumentState(paperId, fileName, 'dirty')
      reloadFromDiskRef.current()
      return
    }
    let alive = true
    const sequence = ++diskReadSequenceRef.current
    window.api
      .readText(paperId, fileName)
      .then((text) => {
        if (!alive || sequence !== diskReadSequenceRef.current)
          return
        contentRef.current = text
        persistedContentRef.current = text
        dirtyRef.current = false
        setValue(text)
        setStatus('ok')
        window.api.emit('reader-page-ready', {})
      })
      .catch((e) => {
        if (!alive || sequence !== diskReadSequenceRef.current)
          return
        setError(String((e as Error)?.message || e))
        setStatus('error')
      })
    return () => {
      alive = false
      if (diskReadSequenceRef.current === sequence)
        diskReadSequenceRef.current += 1
    }
  }, [paperId, fileName])

  const updateZoom = useCallback<MarkdownZoomOptions['onZoom']>((update) => {
    setZoomState((current) => {
      const scale = current.paperId === paperId && current.fileName === fileName
        ? current.scale
        : 1
      return {
        paperId,
        fileName,
        scale: clampMarkdownZoom(update(scale)),
      }
    })
  }, [fileName, paperId])
  const zoomOptions = useMemo(() => ({ onZoom: updateZoom }), [updateZoom])

  const stepZoom = (direction: 1 | -1) => {
    const editor = richEditorRef.current
    if (!sourceMode && editor && !editor.isDestroyed) {
      if (direction === 1)
        editor.commands.zoomMarkdownIn()
      else
        editor.commands.zoomMarkdownOut()
      return
    }
    updateZoom(scale => stepMarkdownZoom(scale, direction))
  }

  useEffect(() => {
    const container = scrollRef.current
    if (!container || status !== 'ok')
      return
    const handleWheel = (event: WheelEvent) => {
      if (event.defaultPrevented)
        return
      const factor = markdownWheelZoomFactor(event)
      if (factor === null)
        return
      event.preventDefault()
      if (factor !== 1)
        updateZoom(scale => scale * factor)
    }
    container.addEventListener('wheel', handleWheel, { capture: sourceMode, passive: false })
    return () => container.removeEventListener('wheel', handleWheel, sourceMode)
  }, [sourceMode, status, updateZoom])

  useEffect(() => watchDocument(paperId, fileName, reloadFromDisk), [fileName, paperId, reloadFromDisk])

  // 关标签前由主进程确认：冲突未解决时拒绝关闭，避免本地稿静默丢失
  useEffect(() => {
    const stopClose = window.api.on('doc-close-request', ({ payload }) => {
      void (async () => {
        await pendingRef.current
        flushRef.current()
        await pendingRef.current
        const conflict = externalConflictRef.current !== null
        if (conflict)
          toast.error('笔记存在未解决的冲突，请先选择保留哪一版')
        window.api.emit('doc-close-response', {
          requestId: payload.requestId,
          saved: !conflict && !dirtyRef.current,
        })
      })()
    })
    window.api.emit('doc-close-ready')
    return stopClose
  }, [])

  // 卸载（React 侧正常拆除时）兜底 flush；关标签的真实落盘靠 blur / view 隐藏触发
  useEffect(() => () => flushRef.current(), [])

  // view 被切走/隐藏（visibilitychange）时立即落盘，补上无 blur 的场景
  useEffect(() => {
    const onVis = () => {
      if (document.visibilityState === 'hidden')
        flushRef.current()
    }
    document.addEventListener('visibilitychange', onVis)
    return () => document.removeEventListener('visibilitychange', onVis)
  }, [])

  const onChange = useCallback(
    (md: string) => {
      setValue(md)
      contentRef.current = md
      const dirty = md !== persistedContentRef.current
      if (dirty !== dirtyRef.current)
        reportDocumentState(paperId, fileName, dirty ? 'dirty' : 'clean')
      dirtyRef.current = dirty
      if (dirtyRef.current && externalConflictRef.current === null) {
        schedule()
      }
      else if (timerRef.current) {
        clearTimeout(timerRef.current)
        timerRef.current = null
      }
    },
    [schedule, fileName, paperId],
  )

  // 失焦即写：点页签条/切标签/点壳窗都会先触发编辑器 blur，是关标签前的实际保存点
  const onBlur = useCallback((md: string) => {
    setValue(md)
    contentRef.current = md
    dirtyRef.current = md !== persistedContentRef.current
    flushRef.current()
  }, [])

  const onSourceBlur = useCallback(() => flushRef.current(), [])

  const keepLocalVersion = useCallback(() => {
    const latest = externalConflictRef.current
    if (latest === null)
      return
    persistedContentRef.current = latest
    diskRevisionRef.current += 1
    externalConflictRef.current = null
    setExternalConflict(null)
    dirtyRef.current = contentRef.current !== latest
    if (dirtyRef.current)
      flushRef.current()
  }, [])

  const useDiskVersion = useCallback(() => {
    const latest = externalConflictRef.current
    if (latest !== null)
      acceptDiskContent(latest)
  }, [acceptDiskContent])

  // 目录侧边栏挤压式动效：与阅读窗 PDF 侧栏同一套（gsap 宽度+透明度，内容定宽不被压扁）
  useLayoutEffect(() => {
    const el = sidebarRef.current
    if (!el)
      return
    gsap.set(el, { width: 0, opacity: 0 })
  }, [])
  useEffect(() => {
    const el = sidebarRef.current
    if (!el)
      return
    gsap.to(el, {
      width: tocOpen ? TOC_W : 0,
      opacity: tocOpen ? 1 : 0,
      duration: isUiMotionReduced()
        ? 0
        : 0.22,
      ease: 'power2.out',
      overwrite: true,
    })
  }, [tocOpen])

  if (status === 'loading') {
    return loadingVisibleFor === loadingKey
      ? <ReaderLoading label="正在加载笔记…" />
      : <div className="h-full bg-panel" aria-busy="true" />
  }
  if (status === 'error') {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 px-10 text-center">
        <FileWarning size={24} className="text-danger-text" />
        <div className="text-base text-text">无法打开此笔记</div>
        <div className="max-w-xl text-sm wrap-break-word text-faint">{error}</div>
      </div>
    )
  }
  return (
    <div className="flex h-full">
      {/* 目录侧边栏：挤压式展开（收起时容器宽 0，内层定宽内容被 overflow 裁掉） */}
      <div
        ref={sidebarRef}
        className="relative h-full flex-none overflow-hidden"
        style={{ width: 0, opacity: 0 }}
        aria-hidden={!tocOpen}
      >
        <div
          className="flex h-full flex-col border-r border-hairline bg-panel"
          style={{ width: TOC_W }}
        >
          <div className="flex h-10 flex-none items-center border-b border-hairline px-3 text-sm text-faint">
            目录
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto py-1">
            {toc.length === 0
              ? (
                  <div className="px-3 py-2 text-sm text-faint">暂无标题</div>
                )
              : (
                  toc.map((a, i) => (
                    <Button
                      variant="ghost"
                      key={a.id}
                      type="button"
                      onClick={() => jumpToc(i)}
                      className={cn(
                        'block w-full cursor-pointer truncate border-0 bg-transparent py-1 pr-2 text-left text-base text-text transition-colors outline-none hover:bg-hover ',
                        a.originalLevel === 1
                          ? 'font-medium'
                          : '',
                      )}
                      style={{
                        paddingLeft: `${12 + (Math.min(a.originalLevel, 3) - 1) * 14}px`,
                      }}
                      title={a.textContent}
                    >
                      {a.textContent || '（无题）'}
                    </Button>
                  ))
                )}
          </div>
        </div>
      </div>
      <div className="relative flex min-h-0 min-w-0 flex-1 flex-col bg-panel">
        {missing && <DocumentRecovery paperId={paperId} fileName={fileName} content={() => contentRef.current} restored={reloadFromDisk} />}
        {undoMerge && value === undoMerge.after && (
          <Button onClick={() => {
            onChange(undoMerge.before)
            setExternalRevision(v => v + 1)
            setUndoMerge(null)
          }}
          >
            撤销自动合并
          </Button>
        )}
        {compare && externalConflict !== null && <DiffEditor height="40vh" original={externalConflict} modified={value} options={{ readOnly: true }} />}
        {externalConflict !== null && (
          <div role="alert" className="border-warning/30 bg-warning/10 flex flex-wrap items-center gap-2 border-b px-4 py-2 text-sm text-text">
            <Button onClick={() => {
              ensureMonacoConfigured()
              setCompare(v => !v)
            }}
            >
              比较修改
            </Button>
            <span className="mr-auto">笔记在其他位置已更新，你的未保存修改仍保留。</span>
            <Button type="button" variant="ghost" size="sm" onClick={useDiskVersion}>使用磁盘版本</Button>
            <Button type="button" size="sm" onClick={keepLocalVersion}>保留我的修改</Button>
          </div>
        )}
        <div
          ref={scrollRef}
          style={{ '--md-note-zoom': zoomScale } as CSSProperties}
          className={cn(
            'relative min-h-0 flex-1 bg-panel',
            sourceMode ? 'overflow-hidden' : 'overflow-y-auto',
          )}
        >
          <div className={sourceMode ? 'hidden' : 'contents'}>
            <MarkdownInput
              value={value}
              externalRevision={externalRevision}
              paperId={paperId}
              documentName={fileName}
              placeholder="开始编写笔记…"
              className="min-h-full"
              contentClassName="md-note-page mx-auto max-w-[53.75rem] px-14 py-10"
              doc
              paperReferences
              autoFocus
              tocOpen={tocOpen}
              zoom={zoomOptions}
              onEditorReady={handleEditorReady}
              onToggleToc={() => setTocOpen(v => !v)}
              onTocChange={setToc}
              onChange={onChange}
              onBlur={onBlur}
            />
          </div>
          {sourceMode && (
            <ErrorBoundary>
              <Suspense fallback={<ReaderLoading label="正在加载源码编辑器…" />}>
                <MarkdownSourceEditor
                  value={value}
                  zoomScale={zoomScale}
                  onChange={onChange}
                  onBlur={onSourceBlur}
                />
              </Suspense>
            </ErrorBoundary>
          )}
        </div>
        <div className="flex flex-none items-center border-t border-hairline">
          <Button
            variant="ghost"
            size="icon-sm"
            type="button"
            className="rounded-none"
            aria-label={sourceMode ? '切换到排版编辑' : '编辑 Markdown 源码'}
            aria-pressed={sourceMode}
            title={sourceMode ? '切换到排版编辑' : '编辑 Markdown 源码'}
            onClick={() => {
              flushRef.current()
              if (!sourceMode)
                setTocOpen(false)
              setSourceMode(current => !current)
            }}
          >
            {sourceMode
              ? (
                  <Eye size={15} aria-hidden="true" />
                )
              : (
                  <Code size={15} aria-hidden="true" />
                )}
          </Button>
          <div className="ml-auto flex items-center">
            {!sourceMode && countEditor && !countEditor.isDestroyed && <MarkdownWordCount editor={countEditor} />}
            <MarkdownZoomControls scale={zoomScale} onStep={stepZoom} />
          </div>
        </div>
      </div>
    </div>
  )
}
