import type { SearchItem } from '@shared/search-net/types'
import { useQueryClient } from '@tanstack/react-query'
import gsap from 'gsap'
import { BookmarkPlus, X } from 'lucide-react'
import { Dialog } from 'radix-ui'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import toast from 'react-hot-toast'
import { useApp } from '@/app/hooks/useApp'
import { Button } from '@/components/ui/Button'
import { Spinner } from '@/components/ui/Spinner'
import { logger } from '@/lib/logger'
import { isUiMotionReduced } from '@/lib/motion'
import { paperPayloadFromItem } from '@/lib/paperPayload'
import { startArxivPdfDownload } from '@/store/arxivDownload'
import { OVERLAY_Z } from '@/styles/overlayZ'
import { absUrl } from '../../../../shared/arxiv/domain'

type Item = SearchItem

const MIN_W = 360
const MAX_W = 760
const DEFAULT_W = 480
const isPreviewDebug = window.location.protocol !== 'file:'

function previewUrl(it: Item): string {
  if (it?.arxiv_id)
    return absUrl(String(it.arxiv_id))
  if (it?.url)
    return it.url
  if (it?.doi)
    return `https://doi.org/${it.doi}`
  return ''
}

function authorsText(it: Item): string {
  const a = Array.isArray(it?.authors)
    ? it.authors
    : []
  if (!a.length)
    return ''
  const head = a.slice(0, 3).join(', ')
  return head + (a.length > 3
    ? ' 等'
    : '')
}

export default function PreviewDrawer({ item, onClosed }: { item: Item, onClosed: () => void }) {
  const { addPaper, settings } = useApp()
  const qc = useQueryClient()
  const overlayRef = useRef<HTMLDivElement | null>(null)
  const panelRef = useRef<HTMLDivElement | null>(null)
  const bodyRef = useRef<HTMLDivElement | null>(null)
  const openedRef = useRef(false)
  const enteredRef = useRef(false)
  const closingRef = useRef(false)
  const widthRef = useRef(DEFAULT_W)
  const urlRef = useRef('')
  const openRequestRef = useRef(0)
  const openingAnimRef = useRef<gsap.core.Timeline | null>(null)
  const didMountRef = useRef(false)
  const draggingRef = useRef(false)
  const [busy, setBusy] = useState(false)
  const [loading, setLoading] = useState(false)
  /** 子 WebView 打开失败原因（非空时 body 显示错误态，不再是一块无反馈的空白） */
  const [loadError, setLoadError] = useState<string | null>(null)
  const url = previewUrl(item)
  urlRef.current = url

  const measure = () => {
    const el = bodyRef.current
    if (!el)
      return null
    const r = el.getBoundingClientRect()
    if (r.width < 2 || r.height < 2)
      return null
    return r
  }

  const syncNow = useCallback(() => {
    const r = measure()
    if (r && openedRef.current) {
      window.api
        .resizePreview(r.left, r.top, r.width, r.height)
        .catch(error => console.error('搜索预览尺寸同步失败', error))
    }
  }, [])

  const openAtCurrentBounds = useCallback(
    (targetUrl: string) => {
      if (!enteredRef.current) {
        if (isPreviewDebug) {
          console.warn('[search-preview] 跳过打开：抽屉过渡尚未完成', { url: targetUrl })
        }
        return
      }
      const r = measure()
      if (!targetUrl || !r) {
        if (isPreviewDebug) {
          console.warn('[search-preview] 跳过打开：缺少 URL 或预览区域尺寸', {
            hasUrl: Boolean(targetUrl),
            hasBody: Boolean(bodyRef.current),
            bounds: r
              ? {
                  x: r.left,
                  y: r.top,
                  width: r.width,
                  height: r.height,
                }
              : null,
          })
        }
        return
      }
      const request = ++openRequestRef.current
      setLoadError(null)
      setLoading(true)
      if (isPreviewDebug) {
        logger().info('[search-preview] 开始打开', {
          request,
          url: targetUrl,
          bounds: {
            x: r.left,
            y: r.top,
            width: r.width,
            height: r.height,
          },
        })
      }
      window.api
        .openPreview(targetUrl, r.left, r.top, r.width, r.height)
        .then(() => {
          if (request !== openRequestRef.current)
            return
          if (isPreviewDebug)
            logger().info('[search-preview] 主进程导航完成', { request })
          openedRef.current = true
          setLoading(false)
          void syncNow()
        })
        .catch((error: unknown) => {
          if (request !== openRequestRef.current)
            return
          if (isPreviewDebug)
            console.error('[search-preview] 主进程导航失败', { request, error })
          openedRef.current = false
          setLoading(false)
          setLoadError(error instanceof Error
            ? error.message
            : String(error))
        })
    },
    [syncNow],
  )

  const closeWebView = useCallback(() => {
    openRequestRef.current += 1
    openedRef.current = false
    try {
      window.api
        .closePreview()
        .catch(error => console.error('关闭搜索预览失败', error))
    }
    catch (error) {
      console.error('关闭搜索预览失败', error)
    }
  }, [])

  // 进入完成后再创建原生子视图，使其边界与抽屉最终位置一致。
  useLayoutEffect(() => {
    const panel = panelRef.current
    const overlay = overlayRef.current
    if (!panel || !overlay) {
      if (isPreviewDebug) {
        console.error('[search-preview] 抽屉节点未挂载', {
          panel: Boolean(panel),
          overlay: Boolean(overlay),
        })
      }
      return
    }
    openedRef.current = false
    enteredRef.current = false
    closingRef.current = false
    const maxW = Math.max(1, Math.min(MAX_W, window.innerWidth - 24))
    const w0 = Math.min(DEFAULT_W, maxW)
    widthRef.current = w0
    panel.style.width = `${w0}px`
    gsap.set(panel, { x: '100%' })
    gsap.set(overlay, { opacity: 0 })
    const duration = isUiMotionReduced()
      ? 0
      : 0.18
    const anim = gsap.timeline({
      onComplete: () => {
        enteredRef.current = true
        openingAnimRef.current = null
        if (isPreviewDebug)
          logger().info('[search-preview] 抽屉进入动画完成')
        openAtCurrentBounds(urlRef.current)
      },
    })
    anim.to(overlay, { opacity: 1, duration, ease: 'power2.out' }, 0).to(
      panel,
      { x: 0, duration, ease: 'power2.out' },
      0,
    )
    openingAnimRef.current = anim
    return () => {
      anim.kill()
      if (openingAnimRef.current === anim)
        openingAnimRef.current = null
    }
  }, [openAtCurrentBounds])

  // 切换论文时复用子 WebView 导航，避免重建页面造成闪烁。
  useEffect(() => {
    if (!didMountRef.current) {
      didMountRef.current = true
      return
    }
    if (url) {
      openAtCurrentBounds(url)
    }
    else {
      setLoadError(null)
      setLoading(false)
      closeWebView()
    }
  }, [url, openAtCurrentBounds, closeWebView])

  // 尺寸变化（窗口缩放 / 拖宽）时同步子 WebView。
  useEffect(() => {
    const el = bodyRef.current
    if (!el)
      return
    let raf = 0
    const syncBounds = () => {
      const panel = panelRef.current
      if (panel) {
        const maxW = Math.max(1, Math.min(MAX_W, window.innerWidth - 24))
        const minW = Math.min(MIN_W, maxW)
        const width = Math.min(maxW, Math.max(minW, widthRef.current))
        widthRef.current = width
        panel.style.width = `${width}px`
      }
      if (!openedRef.current)
        return
      cancelAnimationFrame(raf)
      raf = requestAnimationFrame(syncNow)
    }
    const ro = new ResizeObserver(syncBounds)
    ro.observe(el)
    window.addEventListener('resize', syncBounds)
    return () => {
      ro.disconnect()
      window.removeEventListener('resize', syncBounds)
      cancelAnimationFrame(raf)
    }
  }, [syncNow])

  const onDragStart = useCallback(() => {
    draggingRef.current = true
    document.body.style.userSelect = 'none'
  }, [])
  useEffect(() => {
    const move = (e: PointerEvent) => {
      if (!draggingRef.current)
        return
      const panel = panelRef.current
      if (!panel)
        return
      const maxW = Math.max(1, Math.min(MAX_W, window.innerWidth - 24))
      const minW = Math.min(MIN_W, maxW)
      const w = Math.min(maxW, Math.max(minW, window.innerWidth - 12 - e.clientX))
      widthRef.current = w
      panel.style.width = `${w}px`
    }
    const up = () => {
      if (!draggingRef.current)
        return
      draggingRef.current = false
      document.body.style.userSelect = ''
      syncNow()
    }
    document.addEventListener('pointermove', move)
    document.addEventListener('pointerup', up)
    return () => {
      document.removeEventListener('pointermove', move)
      document.removeEventListener('pointerup', up)
      draggingRef.current = false
      document.body.style.userSelect = ''
    }
  }, [syncNow])

  const close = useCallback(() => {
    if (closingRef.current)
      return
    closingRef.current = true
    enteredRef.current = false
    openingAnimRef.current?.kill()
    openingAnimRef.current = null
    draggingRef.current = false
    document.body.style.userSelect = ''
    setLoading(false)
    closeWebView()
    const panel = panelRef.current
    const overlay = overlayRef.current
    if (!panel || !overlay) {
      onClosed()
      return
    }
    const duration = isUiMotionReduced()
      ? 0
      : 0.16
    const anim = gsap.timeline({ onComplete: onClosed })
    anim.to(panel, { x: '100%', duration, ease: 'power2.in' }, 0).to(
      overlay,
      { opacity: 0, duration, ease: 'power2.in' },
      0,
    )
  }, [closeWebView, onClosed])

  // 卸载时关闭原生子视图，避免视图脱离 DOM 后残留。
  useEffect(() => () => closeWebView(), [closeWebView])

  const onAdd = useCallback(async () => {
    if (busy)
      return
    setBusy(true)
    const res = await addPaper(paperPayloadFromItem(item))
    setBusy(false)
    if (res.error) {
      toast.error(res.error)
      return
    }
    const pid = res.paper?.id
    toast.success('已保存到论文库')
    if (settings.autoDownloadPdf && item?.arxiv_id && pid) {
      startArxivPdfDownload(pid, String(item.arxiv_id))
        .then((ok) => {
          if (!ok)
            return
          void qc.invalidateQueries({
            queryKey: ['papers'],
          })
          toast.success('PDF 已下载')
        })
        .catch(() => {
          toast.error('PDF 下载失败')
        })
    }
  }, [busy, addPaper, item, settings, qc])

  const meta = [
    authorsText(item),
    item?.venue,
    item?.year,
    typeof item?.cited_by === 'number'
      ? `被引 ${item.cited_by}`
      : '',
  ]
    .filter(Boolean)
    .join(' · ')

  return (
    <Dialog.Root open onOpenChange={open => !open && close()}>
      <Dialog.Portal container={document.body}>
        <Dialog.Overlay
          ref={overlayRef}
          className="fixed inset-0 bg-black/20"
          style={{ zIndex: OVERLAY_Z.modal }}
        />
        <Dialog.Content
          ref={panelRef}
          className="fixed inset-y-3 right-3 flex min-h-0 flex-col overflow-hidden rounded-xl border border-panel-border bg-panel shadow-pb-float"
          style={{ width: widthRef.current, zIndex: OVERLAY_Z.modal }}
        >
          <header className="flex h-12 flex-none items-center gap-2 border-b border-panel-border px-3">
            <div className="min-w-0 flex-1">
              <Dialog.Title className="truncate text-base font-semibold text-text">
                {item?.title || '（无标题）'}
              </Dialog.Title>
              <Dialog.Description className="truncate text-sm text-muted">
                {meta || '论文网页预览'}
              </Dialog.Description>
            </div>
            <Button
              variant="default"
              type="button"
              className="flex h-8 flex-none cursor-pointer items-center gap-1 rounded-md border-0 bg-primary px-3 text-base font-medium text-primary-text hover:opacity-90 disabled:cursor-default disabled:opacity-60"
              onClick={() => void onAdd()}
              disabled={busy}
            >
              <BookmarkPlus size={14} />
              {busy ? '保存中…' : '保存'}
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="flex-none"
              onClick={close}
              aria-label="关闭预览"
              title="关闭"
            >
              <X size={16} />
            </Button>
          </header>
          <div className="relative flex min-h-0 flex-1">
            <div
              className="w-1.5 flex-none cursor-col-resize hover:bg-hover"
              onPointerDown={onDragStart}
              aria-hidden="true"
            />
            <div ref={bodyRef} className="relative min-h-0 flex-1 overflow-hidden bg-panel">
              {!url
                ? (
                    <div className="flex h-full flex-col items-center justify-center p-6 text-center text-base text-muted">
                      <p>该结果没有可预览的网页链接。</p>
                    </div>
                  )
                : loadError
                  ? (
                      <div className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center text-base text-danger-text">
                        <p>网页加载失败</p>
                        <p className="max-w-full break-all text-muted">{loadError}</p>
                        <Button variant="outline" type="button" onClick={() => openAtCurrentBounds(url)}>
                          重试
                        </Button>
                      </div>
                    )
                  : loading
                    ? (
                        <div className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center text-base text-muted">
                          <Spinner className="size-5" aria-label="正在加载网页" />
                          <p>正在加载网页…</p>
                        </div>
                      )
                    : null}
            </div>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
