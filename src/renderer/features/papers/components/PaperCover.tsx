import MathText from '@renderer/components/ui/MathText'
import { readQueue, renderCover, writeQueue } from '@renderer/features/papers/lib/coverTasks'
import { useAttachmentsStore } from '@renderer/features/papers/store/attachments'
import { cn } from '@renderer/lib/cn'
import { logger } from '@renderer/lib/logger'
import { PaperCover as skin } from '@renderer/themes/parts/papers'
import { coverVersion } from '@shared/lib/coverVersion'
import { type AttachmentFile } from '@shared/types'
import { FileExclamationPoint } from 'lucide-react'
import { useLayoutEffect, useRef, useState } from 'react'

const covers = new Map<string, { bitmap: ImageBitmap | null }>()
const listeners = new Set<(id: string) => void>()
const pendingPreviews = new Map<string, AbortController>()
let generation = 0

/**
 * @description 清除全部封面或释放已删除论文的位图，保留可见画布的最后一帧。
 */
export function clearMemoryCovers(ids?: string[]): void {
  if (!ids)
    generation++
  for (const id of ids ?? pendingPreviews.keys()) {
    pendingPreviews.get(id)?.abort()
    pendingPreviews.delete(id)
  }
  for (const id of ids ?? covers.keys()) {
    covers.get(id)?.bitmap?.close()
    covers.delete(id)
  }
}

// 同名入口被替换时附件标识会变化，普通源码编辑不影响编译封面。
function coverInputs(files?: AttachmentFile[]) {
  return JSON.stringify(files?.filter(file => file.ext === 'pdf' || file.ext === 'tex')
    .map(file => file.ext === 'pdf'
      ? [
          coverVersion(file),
          file.isMain,
          file.fileName,
        ]
      : [file.id, file.fileName]))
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
  if (!pdf || cached.bitmap)
    return { bitmap: cached.bitmap }
  const version = coverVersion(pdf)
  const bitmap = await renderCover(() => pdf.ext === 'tex'
    ? window.api.latexPreviewRead(id, '', pdf.fileName)
    : window.api.readPdf(id, pdf.fileName), signal)
  if (bitmap && epoch !== null && !signal.aborted && generation === started) {
    const saving = writeQueue(signal, async () => {
      if (generation === started && !signal.aborted && bitmap.width > 0)
        await saveCover(id, version, epoch, bitmap, started)
    }).catch((error) => {
      logger().warn('[paper-grid] 保存封面缓存失败', id, error)
    })
    if (pdf.ext === 'tex')
      await saving
  }
  return { bitmap }
}

/**
 * @description 编译后即使网格未挂载也生成封面，写入完成后通知可见卡片。
 */
export function invalidatePreview(id: string): void {
  clearMemoryCovers([id])
  const controller = new AbortController()
  pendingPreviews.set(id, controller)
  void loadCover(id, controller.signal, generation).then((result) => {
    result?.bitmap?.close()
  }).catch((error) => {
    if (!controller.signal.aborted)
      logger().warn('[paper-grid] 保存编译封面失败', id, error)
  }).finally(() => {
    if (pendingPreviews.get(id) !== controller)
      return
    pendingPreviews.delete(id)
    clearMemoryCovers([id])
    for (const notify of listeners)
      notify(id)
  })
}

/**
 * @description 附件清单刷新后释放变更的离屏封面。已绘制到画布上的图像不受影响。
 */
export function watchCoverChanges(): () => void {
  return useAttachmentsStore.subscribe((state, previous) => {
    for (const id of covers.keys()) {
      const entry = state.byId[id]
      if (entry?.status === 'ok' && entry !== previous.byId[id]
        && coverInputs(entry.files) !== coverInputs(previous.byId[id]?.files)) {
        clearMemoryCovers([id])
      }
    }
  })
}

export default function PaperCover({ id, title, onReadyChange }: {
  id: string
  title: string
  onReadyChange?: (ready: boolean) => void
}) {
  const inputs = coverInputs(useAttachmentsStore(state => state.byId[id]?.files))
  const [revision, setRevision] = useState(0)
  useLayoutEffect(() => {
    const notify = (changed: string) => {
      if (changed === id)
        setRevision(value => value + 1)
    }
    listeners.add(notify)
    return () => {
      listeners.delete(notify)
    }
  }, [id])
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const [status, setStatus] = useState<'loading' | 'ready' | 'empty' | 'error'>('loading')
  useLayoutEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    const draw = (bitmap: ImageBitmap | null) => {
      const target = canvasRef.current
      if (!target || signal.aborted)
        return
      if (!bitmap) {
        onReadyChange?.(false)
        setStatus('empty')
        return
      }
      target.width = bitmap.width
      target.height = bitmap.height
      const context = target.getContext('2d')
      context?.drawImage(bitmap, 0, 0)
      onReadyChange?.(!!context)
      setStatus(context ? 'ready' : 'error')
    }
    const hit = covers.get(id)
    if (hit) {
      covers.delete(id)
      covers.set(id, hit)
      draw(hit.bitmap)
      return
    }
    // 详情栏加载附件清单可能触发重绘。画布仍可用，保留翻面状态直到新结果返回。
    const started = generation
    const job = async () => {
      try {
        const result = await loadCover(id, signal, started)
        if (!result)
          return
        const { bitmap } = result
        if (signal.aborted) {
          bitmap?.close()
          return
        }
        if (started !== generation) {
          draw(bitmap)
          bitmap?.close()
          return
        }
        covers.get(id)?.bitmap?.close()
        covers.delete(id)
        covers.set(id, { bitmap })
        if (covers.size > 48) {
          const oldest = covers.keys().next().value!
          covers.get(oldest)?.bitmap?.close()
          covers.delete(oldest)
        }
        draw(bitmap)
      }
      catch (error) {
        if (!signal.aborted) {
          logger().warn('[paper-grid] 首页预览失败', id, error)
          onReadyChange?.(false)
          setStatus('error')
        }
      }
    }
    void job()
    return () => controller.abort()
  }, [id, revision, inputs, onReadyChange])

  return (
    <>
      <canvas ref={canvasRef} hidden={status !== 'ready'} className="size-full object-contain" aria-hidden />
      {status === 'loading' && <div className={cn('size-full', skin.divAnimatePulse)} />}
      {status === 'empty' && (
        <div className={cn('text-center wrap-anywhere', skin.heading)} aria-hidden>
          <MathText text={title} />
        </div>
      )}
      {status === 'error' && <FileExclamationPoint className={skin.FileExclamationPoint} aria-label="预览加载失败" />}
    </>
  )
}
