import { readQueue, renderCover, writeQueue } from '@renderer/features/papers/lib/coverTasks'
import { useAttachmentsStore } from '@renderer/features/papers/store/attachments'
import { logger } from '@renderer/lib/logger'
import { coverVersion } from '@shared/lib/coverVersion'
import { type AttachmentFile } from '@shared/types'
import { FileExclamationPoint, Inbox } from 'lucide-react'
import { useLayoutEffect, useRef, useState } from 'react'

const covers = new Map<string, { revision: string, bitmap: ImageBitmap | null }>()
let generation = 0

/**
 * @description 清除全部封面或释放已删除论文的位图，保留可见画布的最后一帧。
 */
export function clearMemoryCovers(ids?: string[]): void {
  if (!ids)
    generation++
  for (const id of ids ?? covers.keys()) {
    covers.get(id)?.bitmap?.close()
    covers.delete(id)
  }
}

function revisionOf(pdf: AttachmentFile | null) {
  return pdf
    ? coverVersion(pdf)
    : 'empty'
}

async function saveCover(id: string, version: string, epoch: number, bitmap: ImageBitmap, started: number) {
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height)
  const context = canvas.getContext('2d')
  if (!context)
    return
  context.drawImage(bitmap, 0, 0)
  const blob = await canvas.convertToBlob({ type: 'image/webp', quality: 0.85 })
  const bytes = new Uint8Array(await blob.arrayBuffer())
  if (generation === started)
    await window.api.writeCoverCache(id, version, epoch, bytes)
}

async function loadCover(id: string, signal: AbortSignal, started: number) {
  const cached = await readQueue(signal, async () => {
    const { pdf, epoch, bytes } = await window.api.readCoverCache(id)
    let bitmap: ImageBitmap | null = null
    if (bytes && !signal.aborted) {
      try {
        bitmap = await createImageBitmap(new Blob([
          new Uint8Array(bytes),
        ], { type: 'image/webp' }))
      }
      catch (error) {
        logger().warn('[paper-grid] 解码封面缓存失败', id, error)
      }
    }
    return { pdf, epoch, bitmap }
  })
  if (!cached || signal.aborted) {
    cached?.bitmap?.close()
    return null
  }
  const { pdf, epoch } = cached
  const version = revisionOf(pdf)
  if (!pdf || cached.bitmap)
    return { version, bitmap: cached.bitmap }
  const bitmap = await renderCover(id, pdf.fileName, signal)
  if (bitmap && epoch !== null && !signal.aborted && generation === started) {
    void writeQueue(signal, async () => {
      if (generation === started && !signal.aborted && bitmap.width > 0)
        await saveCover(id, version, epoch, bitmap, started)
    }).catch((error) => {
      logger().warn('[paper-grid] 保存封面缓存失败', id, error)
    })
  }
  return { version, bitmap }
}

function selectedPdf(files: AttachmentFile[]) {
  return files.find(file => file.isMain && file.ext === 'pdf')
    ?? files.find(file => file.ext === 'pdf') ?? null
}

/**
 * @description 附件清单刷新后释放变更的离屏封面。已绘制到画布上的图像不受影响。
 */
export function watchCoverChanges(): () => void {
  return useAttachmentsStore.subscribe((state, previous) => {
    for (const [id, cached] of covers) {
      const entry = state.byId[id]
      if (entry?.status === 'ok' && entry !== previous.byId[id]
        && cached.revision !== revisionOf(selectedPdf(entry.files))) {
        clearMemoryCovers([id])
      }
    }
  })
}

export default function PaperCover({ id }: { id: string }) {
  // 清单按登记时间排序。未读取清单与已确认无 PDF 是两种状态。
  const pdf = useAttachmentsStore((state) => {
    const entry = state.byId[id]
    if (entry?.status !== 'ok')
      return undefined
    return selectedPdf(entry.files)
  })
  const revision = pdf === undefined
    ? undefined
    : revisionOf(pdf)
  const fileName = pdf?.fileName
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const drawnRef = useRef<string | undefined>(undefined)
  const [status, setStatus] = useState<'loading' | 'ready' | 'empty' | 'error'>('loading')
  useLayoutEffect(() => {
    if (revision !== undefined && drawnRef.current === revision)
      return
    const controller = new AbortController()
    const { signal } = controller
    const draw = (bitmap: ImageBitmap | null, version: string) => {
      const target = canvasRef.current
      if (!target || signal.aborted)
        return
      if (!bitmap) {
        drawnRef.current = version
        setStatus('empty')
        return
      }
      target.width = bitmap.width
      target.height = bitmap.height
      const context = target.getContext('2d')
      context?.drawImage(bitmap, 0, 0)
      drawnRef.current = context ? version : undefined
      setStatus(context ? 'ready' : 'error')
    }
    const hit = covers.get(id)
    if (hit && (revision === undefined || hit.revision === revision)) {
      covers.delete(id)
      covers.set(id, hit)
      draw(hit.bitmap, hit.revision)
      return
    }
    // 保留当前画布，等新首页绘制完成后再切换状态。
    const started = generation
    const job = async () => {
      try {
        const result = await loadCover(id, signal, started)
        if (!result)
          return
        const { version, bitmap } = result
        if (signal.aborted) {
          bitmap?.close()
          return
        }
        if (started !== generation) {
          draw(bitmap, version)
          bitmap?.close()
          return
        }
        covers.get(id)?.bitmap?.close()
        covers.delete(id)
        covers.set(id, { revision: version, bitmap })
        if (covers.size > 48) {
          const oldest = covers.keys().next().value!
          covers.get(oldest)?.bitmap?.close()
          covers.delete(oldest)
        }
        draw(bitmap, version)
      }
      catch (error) {
        if (!signal.aborted) {
          logger().warn('[paper-grid] 首页预览失败', id, error)
          drawnRef.current = undefined
          setStatus('error')
        }
      }
    }
    void job()
    return () => controller.abort()
  }, [id, revision, fileName])

  return (
    <>
      <canvas ref={canvasRef} hidden={status !== 'ready'} className="size-full object-contain" aria-hidden />
      {status === 'loading' && <div className="size-full animate-pulse bg-chipbg" />}
      {status === 'empty' && <Inbox className="size-10 text-faint" aria-label="未添加 PDF" />}
      {status === 'error' && <FileExclamationPoint className="size-10 text-faint" aria-label="预览加载失败" />}
    </>
  )
}
