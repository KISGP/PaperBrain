import type React from 'react'
import { useApp } from '@renderer/app/hooks/useApp'
import { Button } from '@renderer/components/ui/Button'
import MathText from '@renderer/components/ui/MathText'
import { ModalPresence } from '@renderer/components/ui/ModalShell'
import { Spinner } from '@renderer/components/ui/Spinner'
import ConfirmDialog from '@renderer/components/widget/ConfirmDialog'
import ErrorBoundary from '@renderer/components/widget/ErrorBoundary'
import AbstractSection from '@renderer/features/papers/inspector/components/AbstractSection'
import AttachmentsSection from '@renderer/features/papers/inspector/components/AttachmentsSection'
import BibtexButton from '@renderer/features/papers/inspector/components/BibtexButton'
import EditPaperDialog from '@renderer/features/papers/inspector/components/EditPaperDialog'
import FiguresSection from '@renderer/features/papers/inspector/components/FiguresSection'
import GroupEditor from '@renderer/features/papers/inspector/components/GroupEditor'
import { IconBtn, Section } from '@renderer/features/papers/inspector/components/primitives'
import ProgressRing from '@renderer/features/papers/inspector/components/ProgressRing'
import TagEditor from '@renderer/features/papers/inspector/components/TagEditor'
import {
  invalidateAttachments,
  useAttachmentsStore,
} from '@renderer/features/papers/store/attachments'
import { cn } from '@renderer/lib/cn'
import { isUiMotionReduced } from '@renderer/lib/motion'
import {
  dateTextOf,
  defaultPdfOf,
  mainAttachmentOf,
  paperUrl,
} from '@renderer/lib/paper'
import { isPaperView, useUiStore } from '@renderer/store/store'
import { OVERLAY_Z } from '@renderer/styles/overlayZ'
import { opensInReader } from '@shared/lib/attachmentKinds'
import { authorsText } from '@shared/lib/paperOrder'
import { type PaperDetail, type PaperPage } from '@shared/types'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import gsap from 'gsap'
import {
  ExternalLink,
  FileText,
  FolderOpen,
  PanelRight,
  Pencil,
  Trash2,
} from 'lucide-react'
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { createPortal } from 'react-dom'
import toast from 'react-hot-toast'

const CommentBox = lazy(() => import('@renderer/features/papers/inspector/components/CommentBox'))

/* 抽屉宽度：可拖拽调整，限制上下限，localStorage 持久化 */
const INSPECTOR_MIN = 280
const INSPECTOR_MAX = 560
const INSPECTOR_DEFAULT = 340
function readInspectorWidth(): number {
  try {
    const v = Number(localStorage.getItem('pb:inspectorWidth'))
    if (Number.isFinite(v) && v >= INSPECTOR_MIN && v <= INSPECTOR_MAX)
      return v
  }
  catch {
    /* ignore */
  }
  return INSPECTOR_DEFAULT
}

export default function InspectorDrawer() {
  const selId = useUiStore(state => state.selId)
  const view = useUiStore(state => state.view)
  const inspectorOpen = useUiStore(state => state.inspectorOpen)
  const { tags, venues, setSelId, patchPaper, deletePaper, setInspectorOpen } = useApp()
  const qc = useQueryClient()
  const elRef = useRef<HTMLElement | null>(null)
  const [initialPanelWidth] = useState(readInspectorWidth)
  const widthRef = useRef(initialPanelWidth)
  const prevOpenRef = useRef(false)
  const [thumbReadyPaperId, setThumbReadyPaperId] = useState<string | null>(null)
  const [paperDialogState, setPaperDialogState] = useState(() => ({
    selectedPaperId: selId,
    confirmDel: false,
    editOpen: false,
  }))
  if (paperDialogState.selectedPaperId !== selId) {
    setPaperDialogState({
      selectedPaperId: selId,
      confirmDel: false,
      editOpen: false,
    })
  }
  const confirmDel = paperDialogState.confirmDel
  const setConfirmDel = useCallback((value: boolean) => {
    setPaperDialogState(current => ({ ...current, confirmDel: value }))
  }, [])
  const [figuresCollapsed, setFiguresCollapsed] = useState(true)
  const [abstractCollapsed, setAbstractCollapsed] = useState(true)
  const [tagsCollapsed, setTagsCollapsed] = useState(true)
  const [groupsCollapsed, setGroupsCollapsed] = useState(true)
  const [commentsCollapsed, setCommentsCollapsed] = useState(true)
  const [attachmentsCollapsed, setAttachmentsCollapsed] = useState(true)
  /* 编辑信息弹窗开关 */
  const editOpen = paperDialogState.editOpen
  const setEditOpen = useCallback((value: boolean) => {
    setPaperDialogState(current => ({ ...current, editOpen: value }))
  }, [])
  /* 显隐只归顶栏开关；「论文类」视图之外临时收起，开关状态不变；图谱浮层要求已选中论文（点节点才弹，残留开关态不凭空弹窗） */
  const inPaperView = isPaperView(view)
  /* 图谱视图宿主切换为右侧悬浮弹层（portal 压过顶栏拖拽条带），其余视图保持停靠栏 */
  const floating = view === 'graph'
  const open = inspectorOpen && inPaperView && (!floating || !!selId)
  const canReuseThumbs = Boolean(selId && open && !floating && prevOpenRef.current)
  const nextThumbReadyPaperId = floating && !open
    ? null
    : canReuseThumbs
      ? selId
      : thumbReadyPaperId === selId
        ? thumbReadyPaperId
        : null
  if (thumbReadyPaperId !== nextThumbReadyPaperId)
    setThumbReadyPaperId(nextThumbReadyPaperId)
  const thumbReady = floating
    ? open
    : Boolean(selId && (thumbReadyPaperId === selId || canReuseThumbs))
  /* 悬浮宿主在开合动画期间保持挂载。 */
  const [floatMounted, setFloatMounted] = useState(false)
  if (floating && open && !floatMounted)
    setFloatMounted(true)
  if (!floating && floatMounted)
    setFloatMounted(false)
  const canAnimateFloatExit = Boolean(
    floating
    && !open
    && floatMounted
    && prevOpenRef.current
    && !isUiMotionReduced(),
  )
  const showFloating = floating && floatMounted && (open || canAnimateFloatExit)
  const floatBackdropRef = useRef<HTMLDivElement | null>(null)
  const initiallyFloatingRef = useRef(floating)
  useLayoutEffect(() => {
    // 浮层随开随挂无宽度动画，跳过停靠栏的初始归零；仅挂载执行一次，floating 取挂载时视图
    if (initiallyFloatingRef.current || !elRef.current)
      return
    gsap.set(elRef.current, { width: 0, opacity: 0 })
  }, [])

  /* 开合：首次为某论文打开时，宽度动画结束后再挂缩略图 src（避免动画期间抢解码）；
     重开同一论文缩略图已在缓存，随动画直接显示；收起态切换论文则解除挂载。
     浮层无宽度动画，缩略图随开合直接就绪/解除。 */
  useEffect(() => {
    if (floating) {
      prevOpenRef.current = open
      return
    }
    const el = elRef.current
    if (!el)
      return
    const wasOpen = prevOpenRef.current
    prevOpenRef.current = open
    const id = selId
    if (!open) {
      gsap.to(el, {
        width: 0,
        opacity: 0,
        duration: isUiMotionReduced()
          ? 0
          : 0.22,
        ease: 'power2.out',
        overwrite: true,
      })
      return
    }
    if (wasOpen) {
      // 已展开时切换论文/视图：无需宽度动画，直接显示
      gsap.set(el, { width: widthRef.current, opacity: 1 })
      return
    }
    gsap.to(el, {
      width: widthRef.current,
      opacity: 1,
      duration: isUiMotionReduced()
        ? 0
        : 0.22,
      ease: 'power2.out',
      overwrite: true,
      onComplete: () => setThumbReadyPaperId(id),
    })
  }, [open, selId, floating])

  /* 悬浮宿主进出动画（淡入+右滑入 0.2s，遮罩同步淡入；关闭反向播放后卸载）：
     快速关-开时 killTweensOf 让 enter 覆盖进行中的 exit（其 onComplete 随之取消、保持挂载）；
     reduced-motion 或元素缺失时直接挂/卸。 */
  useEffect(() => {
    if (!floating || open)
      return
    const el = elRef.current
    const backdrop = floatBackdropRef.current
    if (!el || !backdrop || isUiMotionReduced())
      return
    gsap.killTweensOf([el, backdrop])
    gsap.to(backdrop, {
      opacity: 0,
      duration: 0.2,
      ease: 'power2.out',
      overwrite: true,
    })
    gsap.to(el, {
      opacity: 0,
      x: 16,
      duration: 0.2,
      ease: 'power2.out',
      overwrite: true,
      onComplete: () => setFloatMounted(false),
    })
  }, [open, floating])

  useLayoutEffect(() => {
    const el = elRef.current
    const backdrop = floatBackdropRef.current
    if (!floating || !floatMounted || !open || !el || !backdrop || isUiMotionReduced())
      return
    gsap.fromTo(
      backdrop,
      { opacity: 0 },
      {
        opacity: 1,
        duration: 0.2,
        ease: 'power2.out',
        overwrite: true,
      },
    )
    gsap.fromTo(
      el,
      { opacity: 0, x: 16 },
      {
        opacity: 1,
        x: 0,
        duration: 0.2,
        ease: 'power2.out',
        overwrite: true,
      },
    )
  }, [floating, floatMounted, open])

  /* 左边缘拖拽调宽：向左拖增大宽度；松手持久化；双击复位默认宽度。
     pointer capture 把 move/up 定向到分隔条元素本身，中途卸载不留全局监听与游标残留 */
  const onResizeStart = useCallback(
    (e: React.PointerEvent) => {
      if (!open)
        return
      e.preventDefault()
      const el = elRef.current
      if (!el)
        return
      const handle = e.currentTarget
      handle.setPointerCapture(e.pointerId)
      const startX = e.clientX
      const startW = widthRef.current
      const onMove = (ev: Event) => {
        const next = Math.min(
          INSPECTOR_MAX,
          Math.max(
            INSPECTOR_MIN,
            startW - ((ev as PointerEvent).clientX - startX),
          ),
        )
        widthRef.current = next
        gsap.set(el, { width: next })
      }
      const onUp = () => {
        handle.removeEventListener('pointermove', onMove)
        handle.removeEventListener('pointerup', onUp)
        document.body.style.cursor = ''
        try {
          localStorage.setItem('pb:inspectorWidth', String(widthRef.current))
        }
        catch {
          /* ignore */
        }
      }
      document.body.style.cursor = 'col-resize'
      handle.addEventListener('pointermove', onMove)
      handle.addEventListener('pointerup', onUp)
    },
    [open],
  )
  const resetWidth = useCallback(() => {
    widthRef.current = INSPECTOR_DEFAULT
    if (elRef.current)
      gsap.set(elRef.current, { width: INSPECTOR_DEFAULT })
    try {
      localStorage.setItem('pb:inspectorWidth', String(INSPECTOR_DEFAULT))
    }
    catch {
      /* ignore */
    }
  }, [])

  /* 详情按需取：摘要重字段不进窗口载荷，选中后单独拉取（键随论文切换）；附件缓存单点在 attachments store */
  const detailQuery = useQuery({
    queryKey: ['paperDetail', selId],
    queryFn: () => window.api.paperGet(selId!),
    enabled: !!selId,
  })
  const detail = detailQuery.data
  /* 首帧用窗口缓存里的列表行垫底（点击行必在已加载区段），详情到达后以详情行为准 */
  const p = useMemo<PaperDetail | null>(() => {
    if (!selId)
      return null
    if (detail && detail.id === selId)
      return detail
    for (const [, page] of qc.getQueriesData<PaperPage>({
      queryKey: ['paperPage'],
    })) {
      const hit = page?.rows?.find(r => r.id === selId)
      if (hit)
        return hit
    }
    return null
  }, [qc, selId, detail])
  /* 摘要来自详情行；其余字段仍用列表行（阅读进度等事件只打在列表缓存上，保持即时） */
  const detailAbstract
    = detail && p && detail.id === p.id
      ? detail.abstract
      : undefined
  const attachFiles = useAttachmentsStore(s =>
    p ? s.byId[p.id] : undefined,
  )
  /* 主文件判定与附件区同源（store 缓存；未拉到前回退列表行——列表形态本就无附件，空表瞬态）。
     列表行文件与详情附件结构同形（createdAt 可选），经 PaperDetail 面直接复用判定函数。 */
  const pDetail = useMemo<PaperDetail | null>(() => {
    if (!p)
      return null
    const files
      = attachFiles?.status === 'ok'
        ? attachFiles.files
        : (p.attachments ?? [])
    return { ...p, attachments: files as PaperDetail['attachments'] }
  }, [p, attachFiles])
  const main = pDetail
    ? (mainAttachmentOf(pDetail) ?? defaultPdfOf(pDetail))
    : null
  /* 选中论文即拉附件缓存（store 单点，供主文件判定与附件区） */
  const attachmentPaperId = p?.id
  useEffect(() => {
    if (attachmentPaperId)
      invalidateAttachments(attachmentPaperId)
  }, [attachmentPaperId])
  // 缩略图挂载条件：开合动画结束（thumbReady）且图表区展开
  const showThumbs = thumbReady && !figuresCollapsed

  /* 内容体：身份区与各 Section，停靠栏与悬浮弹层两宿主共用（详情未到时为 null） */
  const contentBody = p
    ? (
        <div
          className={cn(
            'size-full min-w-0 overflow-y-auto bg-panel',
            !floating && 'border-l border-panel-border',
          )}
        >
          {/* 身份区：标题/作者/venue·年 + 阅读进度环 + 顶部图标操作行（随内容滚动） */}
          <div className="relative z-40 px-4 pt-11 pb-3 [-webkit-app-region:no-drag]">
            <div className="mb-2 flex items-center justify-between">
              <span className="text-xs text-faint">论文详情</span>
            </div>

            <div className="text-lg leading-[1.4] font-semibold text-text">
              <MathText text={p.title} />
            </div>
            {/* 进度环钉在作者首行右端：作者换行只向下延展，不推移环 */}
            <div className="mt-1 flex items-start justify-between gap-2">
              <div className="min-w-0 text-sm leading-snug text-muted select-text">
                {authorsText(p)}
              </div>
              <ProgressRing paper={p} onPatch={(id, patch) => void patchPaper(id, patch)} />
            </div>
            <div className="mt-1 truncate text-sm text-muted">
              {[
                p.venue,
                dateTextOf(p),
              ].filter(Boolean).join(' · ')}
            </div>

            <div className="relative mt-2.5 flex items-center gap-0.5">
              {paperUrl(p)
                ? (
                    <IconBtn
                      title="打开原文"
                      onClick={() => {
                        window.api
                          .openExternal(paperUrl(p))
                          .catch(e => toast.error(String((e as Error)?.message ?? e)))
                      }}
                    >
                      <ExternalLink />
                    </IconBtn>
                  )
                : null}
              {main
                ? (
                    <>
                      <IconBtn
                        title="打开"
                        onClick={() => {
                          const n = main.fileName
                          const open = opensInReader(n)
                            ? window.api.openReader(p.id, n)
                            : window.api.openAttachment(p.id, n)
                          open.catch(e =>
                            toast.error(String((e as Error)?.message ?? e)),
                          )
                        }}
                      >
                        <FileText />
                      </IconBtn>
                      <IconBtn
                        title="在资源管理器中显示"
                        onClick={() => {
                          window.api
                            .revealAttachment(p.id, main.fileName)
                            .catch(e =>
                              toast.error(String((e as Error)?.message ?? e)),
                            )
                        }}
                      >
                        <FolderOpen />
                      </IconBtn>
                    </>
                  )
                : null}
              <IconBtn title="编辑信息" onClick={() => setEditOpen(true)}>
                <Pencil />
              </IconBtn>
              <BibtexButton key={p.id} paper={p} />
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                title="删除论文"
                aria-label="删除论文"
                onClick={() => setConfirmDel(true)}
                className="ml-auto text-muted hover:bg-danger-soft hover:text-danger-text"
              >
                <Trash2 />
              </Button>
            </div>
          </div>

          <AbstractSection
            key={p.id}
            text={detailAbstract}
            collapsed={abstractCollapsed}
            onToggle={() => setAbstractCollapsed(v => !v)}
          />

          <Section
            label="标签"
            collapsible
            collapsed={tagsCollapsed}
            onToggle={() => setTagsCollapsed(v => !v)}
          >
            <TagEditor paper={p} tags={tags} onPatch={(id, patch) => void patchPaper(id, patch)} />
          </Section>

          <Section
            label="分组"
            collapsible
            collapsed={groupsCollapsed}
            onToggle={() => setGroupsCollapsed(v => !v)}
          >
            <GroupEditor paper={p} onPatch={(id, patch) => void patchPaper(id, patch)} />
          </Section>

          <Section
            label="注释"
            collapsible
            collapsed={commentsCollapsed}
            onToggle={() => setCommentsCollapsed(v => !v)}
          >
            <ErrorBoundary>
              <Suspense fallback={<Spinner className="m-2" />}>
                <CommentBox paper={p} onPatch={(id, patch) => void patchPaper(id, patch)} />
              </Suspense>
            </ErrorBoundary>
          </Section>

          <FiguresSection
            paperId={p.id}
            open={open}
            showThumbs={showThumbs}
            collapsed={figuresCollapsed}
            mainIsPdf={main?.ext === 'pdf'}
            onToggle={() => setFiguresCollapsed(v => !v)}
          />

          <AttachmentsSection
            paperId={p.id}
            attachments={pDetail?.attachments ?? []}
            collapsed={attachmentsCollapsed}
            onToggle={() => setAttachmentsCollapsed(v => !v)}
          />
        </div>
      )
    : null

  /* 左缘拖宽把手：两宿主同款（贴左缘竖条，拖动调宽、双击复位） */
  const resizeHandle = (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label="拖动调整宽度"
      title="拖动调整宽度，双击复位"
      onPointerDown={onResizeStart}
      onDoubleClick={resetWidth}
      className="absolute inset-y-0 left-0 z-40 w-1 cursor-col-resize bg-transparent transition-colors [-webkit-app-region:no-drag] hover:bg-accent-line/70 active:bg-accent/50"
    />
  )

  /* 编辑与删除确认弹窗（ModalShell 自带 portal），两宿主共用 */
  const dialogs = (
    <>
      <ModalPresence>
        {editOpen && p
          ? (
              <EditPaperDialog
                key={p.id}
                paper={p}
                abstract={detailAbstract}
                venues={venues}
                onPatch={(id, patch) => void patchPaper(id, patch)}
                onClose={() => setEditOpen(false)}
              />
            )
          : null}
      </ModalPresence>
      <ModalPresence>
        {confirmDel && p
          ? (
              <ConfirmDialog
                title="删除论文？"
                onConfirm={() => {
                  void deletePaper(p.id)
                  setSelId(null)
                  setConfirmDel(false)
                }}
                onCancel={() => setConfirmDel(false)}
              >
                <div className="mt-2 text-base break-all text-text">{p.title}</div>
                <div className="mt-2 text-sm leading-relaxed text-muted">
                  将删除该论文及其附件、标注与图表，且不可恢复。
                </div>
              </ConfirmDialog>
            )
          : null}
      </ModalPresence>
    </>
  )

  if (!floating) {
    return (
      <>
        <aside
          ref={elRef}
          className="relative flex-none shrink-0 overflow-hidden border-0 bg-panel p-0"
          aria-live="polite"
          aria-hidden={!open}
        >
          {!p
            ? (
          /* 未选中占位态：开关开着但没有选中论文时给出指引 */
                open
                  ? (
                      <div className="flex size-full flex-col items-center justify-center gap-2 border-l border-panel-border bg-panel px-6 text-center">
                        <PanelRight size={20} className="text-faint" />
                        <span className="text-sm leading-relaxed text-faint">
                          在列表中选择一篇论文查看详情
                        </span>
                      </div>
                    )
                  : null
              )
            : (
                contentBody
              )}
          {open ? resizeHandle : null}
        </aside>
        {dialogs}
      </>
    )
  }

  return (
    <>
      {showFloating
        ? createPortal(
            <>
              <div
                ref={floatBackdropRef}
                className="fixed inset-0 bg-black/20"
                style={{ zIndex: OVERLAY_Z.modal }}
                onClick={() => setInspectorOpen(false)}
                aria-hidden="true"
              />
              <aside
                ref={elRef}
                className="fixed inset-y-3 right-3 flex min-h-0 flex-col overflow-hidden rounded-xl border border-panel-border bg-panel shadow-pb-float"
                style={{ zIndex: OVERLAY_Z.modal, width: widthRef.current }}
                aria-live="polite"
              >
                {p
                  ? (
                      contentBody
                    )
                  : (
                      <div className="flex size-full items-center justify-center">
                        <Spinner className="size-5 text-faint" />
                      </div>
                    )}
                {resizeHandle}
              </aside>
            </>,
            document.body,
          )
        : null}
      {dialogs}
    </>
  )
}
