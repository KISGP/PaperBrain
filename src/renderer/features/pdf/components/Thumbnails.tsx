import type { PdfDocClient } from '../pdfWorker/pdfClient'
// 阅读器左侧缩略图侧边栏：页面位图由 pdf.js 文档 Worker 渲染（ImageBitmap），
// 可视驱动懒加载（IntersectionObserver 提前 200px 触发），点击跳页，当前页高亮。
import { memo, useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/Button'
import { cn } from '@/lib/cn'
import { pdfBitmapStyle, pdfSurfaceColor, usePdfTheme } from '@/lib/pdfTheme'

/**
 * @description 光栅像素宽（≈2x，供 116px CSS 宽显示保持清晰）。
 */
const RASTER_W = 256
/**
 * @description 缩略图 CSS 显示宽度。
 */
const CSS_W = 116
/**
 * @description 每标签缩略图位图缓存（LRU 上限；关闭侧栏再打开无需重渲染）。
 */
const CACHE_MAX = 80
const thumbCaches = new WeakMap<PdfDocClient, Map<number, ImageBitmap>>()

function cacheOf(client: PdfDocClient): Map<number, ImageBitmap> {
  let m = thumbCaches.get(client)
  if (!m) {
    m = new Map()
    thumbCaches.set(client, m)
  }
  return m
}

function cachePut(
  client: PdfDocClient,
  page: number,
  bitmap: ImageBitmap,
): void {
  const m = cacheOf(client)
  m.set(page, bitmap)
  while (m.size > CACHE_MAX) {
    const oldest = m.keys().next().value
    if (oldest === undefined)
      break
    m.get(oldest)?.close()
    m.delete(oldest)
  }
}

function Thumb({
  client,
  n,
  pageW,
  ratio,
}: {
  client: PdfDocClient
  n: number
  pageW: number
  ratio: number
}) {
  const [failed, setFailed] = useState(false)
  const [visible, setVisible] = useState(false)
  const [ready, setReady] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  // PDF 页面主题：缩略图位图与页面同配方（multiply/invert）
  const pdfTheme = usePdfTheme()

  // 进入（或接近）可视区才开始取图
  useEffect(() => {
    const el = ref.current
    if (!el)
      return
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some(e => e.isIntersecting)) {
          setVisible(true)
          io.disconnect()
        }
      },
      { rootMargin: '200px' },
    )
    io.observe(el)
    return () => io.disconnect()
  }, [])

  useEffect(() => {
    if (!visible || ready || failed)
      return
    let alive = true
    const canvas = canvasRef.current
    const draw = (bitmap: ImageBitmap): boolean => {
      if (!canvas)
        return false
      if (canvas.width !== bitmap.width || canvas.height !== bitmap.height) {
        canvas.width = bitmap.width
        canvas.height = bitmap.height
      }
      const ctx = canvas.getContext('2d')
      if (!ctx)
        return false
      ctx.clearRect(0, 0, canvas.width, canvas.height)
      ctx.drawImage(bitmap, 0, 0)
      return true
    }
    const cached = cacheOf(client).get(n)
    if (cached) {
      if (draw(cached))
        setReady(true)
      return
    }
    client
      .render(n, RASTER_W / pageW, 1, `thumb:${n}`)
      .then((res) => {
        if (!alive || !res)
          return
        if (draw(res.bitmap)) {
          cachePut(client, n, res.bitmap)
          setReady(true)
        }
        else {
          res.bitmap.close()
          setFailed(true)
        }
      })
      .catch(() => {
        if (alive)
          setFailed(true)
      })
    return () => {
      alive = false
      client.cancel(`thumb:${n}`)
    }
  }, [
    visible,
    ready,
    failed,
    client,
    n,
    pageW,
  ])

  return (
    <div
      ref={ref}
      className="relative w-full"
      style={{
        height: Math.round(CSS_W * ratio) + 2,
        background: pdfSurfaceColor(pdfTheme),
      }}
    >
      {/* canvas 必须常驻：渲染结果回来时才能拿到 ref 绘制；未就绪时用 invisible 占位 */}
      <canvas
        ref={canvasRef}
        aria-label={`第 ${n} 页`}
        className={cn(
          'h-full w-full border border-panel-border',
          !ready && 'invisible',
        )}
        style={pdfBitmapStyle(pdfTheme)}
      />
      {!ready
        && (failed
          ? (
              <div className="absolute inset-0 flex items-center justify-center border border-panel-border bg-chipbg text-2xs text-faint">
                无法预览
              </div>
            )
          : (
              <div className="absolute inset-0 animate-[skel-pulse_1.6s_ease-in-out_infinite] border border-panel-border bg-chipbg" />
            ))}
    </div>
  )
}

function Thumbnails({
  client,
  pageSizes,
  page,
  onJump,
}: {
  client: PdfDocClient
  pageSizes: { w: number, h: number }[]
  page: number
  onJump: (n: number) => void
}) {
  const itemRefs = useRef<Record<number, HTMLButtonElement | null>>({})

  // 当前页变化（点击/跳页/滚动）时让对应缩略图滚入视野
  useEffect(() => {
    itemRefs.current[page]?.scrollIntoView({ block: 'nearest' })
  }, [page])

  return (
    <div
      data-thumbs-root
      className="flex h-full w-full flex-none flex-col overflow-y-auto bg-panel py-3"
      aria-label="页面缩略图"
    >
      <div className="mx-auto flex w-35 flex-col">
        {pageSizes.map((s, i) => {
          const n = i + 1
          const on = n === page
          return (
            <Button
              variant="ghost"
              key={n}
              ref={(el) => {
                itemRefs.current[n] = el
              }}
              type="button"
              className={cn(
                'mb-1 flex cursor-pointer flex-col items-center h-fit gap-0.5 rounded border-0 bg-transparent p-0.5 ',
                on ? 'ring-1 ring-accent' : 'hover:bg-hover',
              )}
              aria-current={on ? 'true' : undefined}
              onClick={() => onJump(n)}
            >
              <Thumb client={client} n={n} pageW={s.w} ratio={s.h / s.w} />
              <span
                className={cn(
                  'select-none pb-0.5 text-xs leading-none ',
                  on ? 'text-accent' : 'text-faint',
                )}
              >
                {n}
              </span>
            </Button>
          )
        })}
      </div>
    </div>
  )
}

export default memo(Thumbnails)
