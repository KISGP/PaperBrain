/**
 * @description 选中批注的边缘拖动微调：前后把手语义——拖把手 = 从锚点字符向光标重新选文本；拖后把手 = 终点向光标移动，
 * 拖前把手 = 起点向光标移动（光标越过锚点即覆盖为空，不提交）。光标字符用 document.caretRangeFromPoint
 * （浏览器处理双栏/阅读顺序），锚点字符用 charPosNear 定位；锚点↔光标 Range 经 buildSelectionQuads
 * （选区同源几何）生成 quads——首尾行可停半行，跨栏自动分段。
 */

import type { Rect } from '@renderer/lib/pageGeometry'
import type { Annotation, AnnotationSegment } from '@shared/types'
import type { PointerEvent as ReactPointerEvent, RefObject } from 'react'
import { buildSelectionQuads, charPosNear, segmentsOf } from '@renderer/lib/pageGeometry'
import { useState } from 'react'

export default function useEdgeDrag(opts: {
  wrapRef: RefObject<HTMLDivElement | null>
  textLayerRef: RefObject<HTMLDivElement | null>
  pageNumber: number
  onUpdate: (id: string, patch: { segments?: AnnotationSegment[] }) => void
}) {
  const { wrapRef, textLayerRef, pageNumber, onUpdate } = opts
  /** 边缘拖动进行中：本页被拖批注的实时 quads（松手落库前的高亮覆盖） */
  const [dragQuads, setDragQuads] = useState<{ id: string, quads: Rect[] } | null>(null)

  /**
   * 选中批注的边缘拖动：edge = 拖动的端点（back = 终点把手，front = 起点把手）。
   *  pointer capture 把 move/up 定向到把手元素本身，翻页/组件卸载都不留全局监听。
   */
  const startHandleDrag
    = (a: Annotation, edge: 'front' | 'back') => (ev: ReactPointerEvent) => {
      ev.preventDefault()
      ev.stopPropagation()
      const handle = ev.currentTarget
      const wrap = wrapRef.current
      if (!wrap)
        return
      const rect = wrap.getBoundingClientRect()
      const layer = textLayerRef.current
      const segs = segmentsOf(a)
      const segIdx = segs.findIndex(sg => sg.page === pageNumber)
      // ink 段无 quads，且把手本就不对 ink 批注渲染（防御性兜底）
      const seg = segIdx >= 0
        ? segs[segIdx]
        : undefined
      if (!seg?.quads?.length)
        return
      const base = seg.quads.map(v => ({ ...v }))
      const first = base[0]
      const last = base[base.length - 1]
      if (!first || !last || !layer)
        return
      // 锚点字符：back 把手锚定批注起点之前；front 把手锚定批注终点之后
      const anchor
        = edge === 'back'
          ? charPosNear(layer, rect, { x: first.x, y: first.y + first.h / 2 }, false)
          : charPosNear(layer, rect, { x: last.x + last.w, y: last.y + last.h / 2 }, true)
      if (!anchor)
        return
      // 全部前置校验通过才捕获指针:防御分支提前返回时不得留下无人监听的捕获
      handle.setPointerCapture(ev.pointerId)
      const anchorRange = document.createRange()
      anchorRange.setStart(anchor.node, anchor.offset)
      anchorRange.setEnd(anchor.node, anchor.offset)

      /**
       * @description 光标位置 → 覆盖 quads 与覆盖文本：锚点↔光标 Range，几何经选区同源几何生成，
       *  文本取 Range.toString()（与创建链路 sel.toString() 同源，文本与几何同源不会错位）；覆盖为空返回 null。
       */
      const quadsAt = (e: { clientX: number, clientY: number }): { quads: Rect[], text: string } | null => {
        const caret = document.caretRangeFromPoint(e.clientX, e.clientY)
        if (!caret || !layer || !layer.contains(caret.startContainer))
          return null
        const range = document.createRange()
        if (anchorRange.compareBoundaryPoints(Range.START_TO_START, caret) <= 0) {
          range.setStart(anchorRange.startContainer, anchorRange.startOffset)
          range.setEnd(caret.startContainer, caret.startOffset)
        }
        else {
          range.setStart(caret.startContainer, caret.startOffset)
          range.setEnd(anchorRange.startContainer, anchorRange.startOffset)
        }
        const { quads } = buildSelectionQuads(range, layer, wrapRef.current?.getBoundingClientRect() ?? rect)
        return quads.length
          ? {
              quads,
              text: range.toString(),
            }
          : null
      }

      const move = (e: Event) => {
        const cov = quadsAt(e as PointerEvent)
        if (!cov) {
          // 覆盖为空（光标回到锚点/越出文本层）→ 保持原 quads
          setDragQuads({ id: a.id, quads: base })
          return
        }
        setDragQuads({ id: a.id, quads: cov.quads })
      }
      const up = (e: Event) => {
        handle.removeEventListener('pointermove', move)
        handle.removeEventListener('pointerup', up)
        handle.removeEventListener('pointercancel', cancel)
        const cov = quadsAt(e as PointerEvent)
        if (!cov) {
          setDragQuads(null)
          return
        }
        // 覆盖文本随 Range 同步更新（否则侧栏摘录仍是拖动前的旧文本）；空文本回退旧原文
        const newSegs = segs.map((sg, i) =>
          i === segIdx
            ? { ...sg, quads: cov.quads, text: cov.text.trim() || sg.text }
            : sg,
        )
        setDragQuads(null)
        onUpdate(a.id, { segments: newSegs })
      }
      // 系统手势打断拖动:丢弃覆盖态恢复原状,监听一并清理
      function cancel(): void {
        handle.removeEventListener('pointermove', move)
        handle.removeEventListener('pointerup', up)
        handle.removeEventListener('pointercancel', cancel)
        setDragQuads(null)
      }
      handle.addEventListener('pointermove', move)
      handle.addEventListener('pointerup', up)
      handle.addEventListener('pointercancel', cancel)
    }

  return { dragQuads, startHandleDrag }
}
