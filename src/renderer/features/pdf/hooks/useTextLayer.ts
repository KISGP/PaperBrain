/**
 * @description pdf.js 文本层按页构建并记构建档位，settled scale 跨大档位才重建；后台页在空闲时串行构建。
 * 其余缩放由引擎按 settled / 构建档位写文本层 transform 桥接，选区 quads 取实时 Range 几何归一化。
 */

import { type PdfViewportEngine } from '@renderer/features/pdf/lib/viewportEngine'
import { type PdfDocClient } from '@renderer/features/pdf/pdfWorker/pdfClient'
import { type PageInfo } from '@renderer/features/pdf/pdfWorker/pdfDocTypes'
import { logger } from '@renderer/lib/logger'
import { TextLayer } from 'pdfjs-dist'
import { type RefObject, useCallback, useEffect, useRef, useState } from 'react'

/**
 * @description 重建档位阈值：settled scale 相对构建档位的偏差超过该值才重建（其余纯 transform 桥接）。
 */
const REBUILD_RATIO = 0.25
/**
 * @description 零宽与软连字符字符集：不可见 span 按字符可见性判定（零布局读）。
 */
const INVISIBLE_CHARS = /[\u00AD\u200B-\u200F\u2060\uFEFF]/g

const textLayerSelectionEnds = new Map<HTMLDivElement, HTMLDivElement>()
let textLayerSelectionAbortController: AbortController | null = null

function resetTextLayerSelection(end: HTMLDivElement, textLayer: HTMLDivElement): void {
  if (!textLayer.classList.contains('selecting') && !end.style.width && !end.style.height && end.parentNode === textLayer)
    return
  if (textLayer.lastChild !== end)
    textLayer.append(end)
  end.style.width = ''
  end.style.height = ''
  textLayer.classList.remove('selecting')
}

function enableTextLayerSelectionListener(): void {
  if (textLayerSelectionAbortController)
    return
  const controller = new AbortController()
  textLayerSelectionAbortController = controller
  const { signal } = controller
  let isPointerDown = false
  let previousRange: Range | null = null
  const firstTextLayer = textLayerSelectionEnds.keys().next().value
  const skipEndpointAdjustment = firstTextLayer
    ? getComputedStyle(firstTextLayer).getPropertyValue('-moz-user-select') === 'none'
    : false
  const resetAll = () => {
    textLayerSelectionEnds.forEach((end, textLayer) => resetTextLayerSelection(end, textLayer))
  }

  document.addEventListener('pointerdown', () => {
    isPointerDown = true
  }, { signal })
  document.addEventListener('pointerup', () => {
    isPointerDown = false
    resetAll()
  }, { signal })
  window.addEventListener('blur', () => {
    isPointerDown = false
    resetAll()
  }, { signal })
  document.addEventListener('keyup', () => {
    if (!isPointerDown)
      resetAll()
  }, { signal })
  document.addEventListener('selectionchange', () => {
    const selection = document.getSelection()
    if (!selection || selection.rangeCount === 0 || selection.isCollapsed) {
      previousRange = null
      resetAll()
      return
    }

    const activeTextLayers = new Set<HTMLDivElement>()
    for (let i = 0; i < selection.rangeCount; i++) {
      const range = selection.getRangeAt(i)
      for (const textLayer of textLayerSelectionEnds.keys()) {
        if (!activeTextLayers.has(textLayer) && range.intersectsNode(textLayer)) {
          activeTextLayers.add(textLayer)
        }
      }
    }
    for (const [textLayer, end] of textLayerSelectionEnds) {
      if (activeTextLayers.has(textLayer))
        textLayer.classList.add('selecting')
      else resetTextLayerSelection(end, textLayer)
    }

    if (skipEndpointAdjustment)
      return
    const range = selection.getRangeAt(0)
    const modifyStart = previousRange !== null && (
      range.compareBoundaryPoints(Range.END_TO_END, previousRange) === 0
      || range.compareBoundaryPoints(Range.START_TO_END, previousRange) === 0
    )
    const endpoint = modifyStart ? range.startContainer : range.endContainer
    const anchor = endpoint.nodeType === Node.TEXT_NODE
      ? endpoint.parentNode
      : endpoint
    if (!(anchor instanceof Element)) {
      previousRange = range.cloneRange()
      return
    }
    const parentTextLayer = anchor.parentElement?.closest('.textLayer') as HTMLDivElement | null
    const end = parentTextLayer
      ? textLayerSelectionEnds.get(parentTextLayer)
      : undefined
    const anchorParent = anchor.parentElement
    if (parentTextLayer && end && anchorParent) {
      end.style.width = parentTextLayer.style.width
      end.style.height = parentTextLayer.style.height
      anchorParent.insertBefore(end, modifyStart ? anchor : anchor.nextSibling)
    }
    previousRange = range.cloneRange()
  }, { signal })
}

function registerTextLayerSelectionEnd(textLayer: HTMLDivElement): () => void {
  const end = document.createElement('div')
  end.className = 'endOfContent'
  textLayer.append(end)
  const onMouseDown = () => textLayer.classList.add('selecting')
  textLayer.addEventListener('mousedown', onMouseDown)
  textLayerSelectionEnds.set(textLayer, end)
  enableTextLayerSelectionListener()

  return () => {
    textLayer.removeEventListener('mousedown', onMouseDown)
    if (textLayerSelectionEnds.get(textLayer) !== end)
      return
    textLayerSelectionEnds.delete(textLayer)
    end.remove()
    textLayer.classList.remove('selecting')
    if (textLayerSelectionEnds.size === 0) {
      textLayerSelectionAbortController?.abort()
      textLayerSelectionAbortController = null
    }
  }
}

/**
 * @description 单页文本层构建任务。
 */
interface TextLayerBuildTask {
  pageNumber: number
  isPriority: () => boolean
  currentPage: () => number
  isAlive: () => boolean
  run: () => Promise<void>
}

const textLayerBuildQueue: TextLayerBuildTask[] = []
let textLayerBuildActive = false
let idleBuildId: number | null = null
let fallbackBuildTimer: number | null = null

function cancelDeferredBuild(): void {
  if (idleBuildId !== null) {
    window.cancelIdleCallback(idleBuildId)
    idleBuildId = null
  }
  if (fallbackBuildTimer !== null) {
    window.clearTimeout(fallbackBuildTimer)
    fallbackBuildTimer = null
  }
}

function pumpTextLayerBuildQueue(allowBackground = false): void {
  if (textLayerBuildActive)
    return
  for (let i = textLayerBuildQueue.length - 1; i >= 0; i--) {
    if (!textLayerBuildQueue[i].isAlive())
      textLayerBuildQueue.splice(i, 1)
  }
  textLayerBuildQueue.sort(
    (a, b) =>
      Number(b.isPriority()) - Number(a.isPriority())
      || Math.abs(a.pageNumber - a.currentPage()) - Math.abs(b.pageNumber - b.currentPage())
      || a.pageNumber - b.pageNumber,
  )
  const task = textLayerBuildQueue[0]
  if (!task) {
    cancelDeferredBuild()
    return
  }
  if (!task.isPriority() && !allowBackground) {
    if (idleBuildId === null && fallbackBuildTimer === null) {
      if (typeof window.requestIdleCallback === 'function') {
        idleBuildId = window.requestIdleCallback(() => {
          idleBuildId = null
          pumpTextLayerBuildQueue(true)
        }, { timeout: 500 })
      }
      else {
        fallbackBuildTimer = window.setTimeout(() => {
          fallbackBuildTimer = null
          pumpTextLayerBuildQueue(true)
        }, 220)
      }
    }
    return
  }
  cancelDeferredBuild()
  textLayerBuildQueue.shift()
  textLayerBuildActive = true
  void task.run().finally(() => {
    textLayerBuildActive = false
    pumpTextLayerBuildQueue()
  })
}

function enqueueTextLayerBuild(task: TextLayerBuildTask): void {
  textLayerBuildQueue.push(task)
  pumpTextLayerBuildQueue()
}

function cancelTextLayerBuild(task: TextLayerBuildTask): void {
  const index = textLayerBuildQueue.indexOf(task)
  if (index >= 0)
    textLayerBuildQueue.splice(index, 1)
  pumpTextLayerBuildQueue()
}

/**
 * @description 页挂载 / 页几何变化时按当前 settled scale 构建一次并向引擎上报构建档位。
 * settled scale 跨档（偏差 > 25%）才重建，其余场景引擎对文本层写 transform 桥接，主线程零重建零布局读。
 * @remarks 当前和优先页按距当前页排序串行构建，后台页在空闲时处理；卸载或换档会取消排队任务及在途渲染。
 * 文本层使用 PDF.js 的末端锚点维持原生选区在空白区域拖动时的焦点方向。构建档位在发起时同步占位，挂载与跨档 effect 同帧触发时可避免重复构建；失败后归零以允许重试。
 */
export default function useTextLayer(opts: {
  client: PdfDocClient
  /** 视口引擎：构建完成后上报构建档位（文本层桥接 transform 的分母） */
  engine: PdfViewportEngine
  pageInfo: PageInfo
  pageNumber: number
  /** settled scale：构建档位基准与跨档判定输入 */
  scale: number
  priority?: boolean
  textLayerRef: RefObject<HTMLDivElement | null>
}) {
  const { client, engine, pageInfo, pageNumber, scale, priority, textLayerRef } = opts

  /** 构建档位（0=无层）：构建发起时同步占位 */
  const buildScaleRef = useRef(0)
  /** 在途构建的清理函数：卸载与跨档重建时顶掉旧构建 */
  const disposeRef = useRef<(() => void) | null>(null)
  /** priority 镜像：经 ref 读取，翻页变化不引发重建 */
  const priorityRef = useRef(priority)
  priorityRef.current = priority

  useEffect(() => {
    pumpTextLayerBuildQueue()
  }, [priority])

  const build = useCallback(
    (targetScale: number) => {
      const container = textLayerRef.current
      if (!container)
        return
      let alive = true
      let layer: TextLayer | null = null
      let cancelRead: (() => void) | undefined
      let disposeSelectionEnd: (() => void) | null = null
      let task: TextLayerBuildTask
      buildScaleRef.current = targetScale
      const dispose = () => {
        alive = false
        cancelRead?.()
        cancelTextLayerBuild(task)
        disposeSelectionEnd?.()
        disposeSelectionEnd = null
        try {
          if (layer && layer.cancel)
            layer.cancel()
        }
        catch {
          /* ignore */
        }
      }
      disposeRef.current?.()
      disposeRef.current = dispose
      task = {
        pageNumber,
        isPriority: () => priorityRef.current ?? false,
        currentPage: () => engine.store.getState().page,
        isAlive: () => alive,
        run: async () => {
          try {
            // 重新编译会直接终止旧 Worker，未返回的取文请求不能阻塞共享队列。
            const cancelled = new Promise<null>((resolve) => {
              cancelRead = () => resolve(null)
            })
            const tc = await Promise.race([
              client.text(pageNumber),
              cancelled,
            ])
            cancelRead = undefined
            if (!alive || !tc)
              return
            const vw = pageInfo.width * targetScale
            const vh = pageInfo.height * targetScale
            container.innerHTML = ''
            container.style.width = `${vw}px`
            container.style.height = `${vh}px`
            container.style.setProperty('--scale-factor', String(targetScale))
            // TextLayer 只需要 {scale, rotation, rawDims}；主线程没有 PageViewport 实例，
            // 用同语义纯对象（setLayerDimensions 对非 PageViewport 会跳过尺寸设置，尺寸由上面显式给）。
            const vpLike = {
              scale: targetScale,
              rotation: pageInfo.rotation,
              rawDims: pageInfo.rawDims,
              width: vw,
              height: vh,
            }
            layer = new TextLayer({
              textContentSource: tc as never,
              container,
              viewport: vpLike as never,
            })
            await layer.render()
            if (!alive)
              return
            engine.setTextBuildScale(pageNumber, targetScale)
            // 旋转文本与不可见字符会生成偏离字形的选区矩形，因此不参与选择。
            const disableSelect = (el: HTMLElement) => {
              el.style.userSelect = 'none'
              el.style.setProperty('-webkit-user-select', 'none')
              el.style.pointerEvents = 'none'
            }
            const divs: HTMLElement[] = layer.textDivs || []
            for (const el of divs) {
              const tf = el.style.transform || ''
              const m = tf.match(/matrix\(([^)]+)\)/)
              let rotated = false
              if (m) {
                const p = m[1].split(',').map(v => Number.parseFloat(v))
                rotated = Math.abs(p[1] || 0) > 0.01 || Math.abs(p[2] || 0) > 0.01
              }
              else if (/rotate\(/.test(tf)) {
                rotated = true
              }
              if (rotated || !(el.textContent || '').replace(INVISIBLE_CHARS, '').trim()) {
                disableSelect(el)
              }
            }
            disposeSelectionEnd = registerTextLayerSelectionEnd(container)
          }
          catch (e) {
            disposeSelectionEnd?.()
            disposeSelectionEnd = null
            if (!alive)
              return
            buildScaleRef.current = 0
            logger().warn(`文本层构建失败 page=${pageNumber}:`, e instanceof Error
              ? e.message
              : String(e))
          }
        },
      }
      enqueueTextLayerBuild(task)
    },
    [
      client,
      engine,
      pageInfo,
      pageNumber,
      textLayerRef,
    ],
  )

  const [visible, setVisible] = useState(false)
  useEffect(() => {
    const element = textLayerRef.current
    if (!element)
      return
    const observer = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting))
    observer.observe(element.parentElement ?? element)
    return () => observer.disconnect()
  }, [textLayerRef])

  // 保留已构建的文本层，避免跨页选区因滚动丢失。
  useEffect(() => {
    return () => {
      disposeRef.current?.()
      disposeRef.current = null
      buildScaleRef.current = 0
    }
  }, [build])

  // 跨档重建：settled scale 相对构建档位偏差超阈值才重建
  useEffect(() => {
    if (priority === false && !visible)
      return
    const built = buildScaleRef.current
    if (built > 0 && Math.abs(scale / built - 1) <= REBUILD_RATIO)
      return
    build(scale)
  }, [build, scale, priority, visible])
}
