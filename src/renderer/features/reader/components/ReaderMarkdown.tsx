import type { TableOfContentDataItem } from '@tiptap/extension-table-of-contents'
import gsap from 'gsap'
import { Code, Eye, FileWarning } from 'lucide-react'
// 阅读窗 Markdown 笔记标签：排版与源码编辑共用同一份 Markdown 文本。
// 自动保存：输入防抖 800ms 写盘，失焦/切走（view 隐藏）即时 flush；写失败 toast + 日志。
// 目录侧边栏（左缘，挤压式动效与 PDF 侧栏同一套）；不挂 PDF worker、批注与阅读进度采集。
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'
import toast from 'react-hot-toast'
import { Button } from '@/components/ui/Button'
import MarkdownInput from '@/components/ui/MarkdownInput'
import ErrorBoundary from '@/components/widget/ErrorBoundary'
import { cn } from '@/lib/cn'
import { logger } from '@/lib/logger'
import { isUiMotionReduced } from '@/lib/motion'

/**
 * @description Markdown 源码编辑器，仅在源码模式下加载。
 */
const MarkdownSourceEditor = lazy(() => import('./MarkdownSourceEditor'))

/**
 * @description 输入停止到落盘的防抖间隔。
 */
const AUTOSAVE_MS = 800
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
  const [error, setError] = useState('')
  // 加载时的文件内容：MarkdownInput 的外部 value（Esc 还原语义即「回到上次读到的文件」）
  const [value, setValue] = useState('')
  const [sourceMode, setSourceMode] = useState(false)
  // 最新编辑内容（flush 用，不经 state；dirty 标记是否有未落盘修改）
  const contentRef = useRef('')
  const dirtyRef = useRef(false)
  const savingRef = useRef(false)
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  // 目录侧边栏（按钮簇开关；锚点随文档持续上行）
  const [tocOpen, setTocOpen] = useState(false)
  const [toc, setToc] = useState<TableOfContentDataItem[]>([])
  const sidebarRef = useRef<HTMLDivElement>(null)
  const scrollRef = useRef<HTMLDivElement>(null)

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

  // flush 与自身续延经 ref 解环（回调身份须稳定），声明在前、装配在后
  const flushRef = useRef<() => void>(() => {})

  /** 立即落盘（幂等）：无未保存内容或在写中则跳过；写完仍有新输入则续延一次 */
  const flush = useCallback(() => {
    if (timerRef.current) {
      clearTimeout(timerRef.current)
      timerRef.current = null
    }
    if (!dirtyRef.current || savingRef.current)
      return
    savingRef.current = true
    const markdown = contentRef.current
    window.api
      .writeText(paperId, fileName, markdown)
      .then(() => {
        if (contentRef.current === markdown)
          dirtyRef.current = false
      })
      .catch((e) => {
        const msg = String((e as Error)?.message || e)
        logger().error(`[note] 笔记保存失败 ${fileName}: ${msg}`)
        toast.error(`笔记保存失败：${msg}`)
      })
      .finally(() => {
        savingRef.current = false
        if (dirtyRef.current)
          timerRef.current = setTimeout(flushRef.current, AUTOSAVE_MS)
      })
  }, [paperId, fileName])
  flushRef.current = flush

  /** 输入防抖写盘 */
  const schedule = useCallback(() => {
    if (timerRef.current)
      clearTimeout(timerRef.current)
    timerRef.current = setTimeout(() => flushRef.current(), AUTOSAVE_MS)
  }, [])

  // 首次加载文件全文；单标签单文件，中途不跟随外部变更（保存即写同一路径）
  useEffect(() => {
    let alive = true
    window.api
      .readText(paperId, fileName)
      .then((text) => {
        if (!alive)
          return
        contentRef.current = text
        setValue(text)
        setStatus('ok')
      })
      .catch((e) => {
        if (!alive)
          return
        setError(String((e as Error)?.message || e))
        setStatus('error')
      })
    return () => {
      alive = false
    }
  }, [paperId, fileName])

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
      dirtyRef.current = true
      schedule()
    },
    [schedule],
  )

  // 失焦即写：点页签条/切标签/点壳窗都会先触发编辑器 blur，是关标签前的实际保存点
  const onBlur = useCallback((md: string) => {
    setValue(md)
    contentRef.current = md
    dirtyRef.current = true
    flushRef.current()
  }, [])

  const onSourceBlur = useCallback(() => flushRef.current(), [])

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
    return (
      <div className="flex h-full items-center justify-center text-base text-faint">
        加载中…
      </div>
    )
  }
  if (status === 'error') {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 px-10 text-center">
        <FileWarning size={24} className="text-danger-text" />
        <div className="text-base text-text">无法打开此笔记</div>
        <div className="max-w-xl break-words text-sm text-faint">{error}</div>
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
                      key={`${i}-${a.id}`}
                      type="button"
                      onClick={() => jumpToc(i)}
                      className={cn(
                        'block w-full cursor-pointer truncate border-0 bg-transparent pr-2 py-1 text-left text-base text-text outline-none transition-colors hover:bg-hover ',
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
        <div
          ref={scrollRef}
          className={cn(
            'relative min-h-0 flex-1 bg-panel',
            sourceMode ? 'overflow-hidden' : 'overflow-y-auto',
          )}
        >
          {sourceMode
            ? (
                <ErrorBoundary>
                  <Suspense
                    fallback={(
                      <div className="flex h-full items-center justify-center text-sm text-faint">
                        正在加载源码编辑器…
                      </div>
                    )}
                  >
                    <MarkdownSourceEditor
                      value={value}
                      onChange={onChange}
                      onBlur={onSourceBlur}
                    />
                  </Suspense>
                </ErrorBoundary>
              )
            : (
                <MarkdownInput
                  value={value}
                  paperId={paperId}
                  placeholder="开始编写笔记…"
                  className="min-h-full"
                  contentClassName="md-note-page mx-auto max-w-[53.75rem] px-14 py-10"
                  doc
                  autoFocus
                  tocOpen={tocOpen}
                  onToggleToc={() => setTocOpen(v => !v)}
                  onTocChange={setToc}
                  onChange={onChange}
                  onBlur={onBlur}
                />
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
        </div>
      </div>
    </div>
  )
}
