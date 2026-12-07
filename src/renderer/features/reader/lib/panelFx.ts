/**
 * @description 面板通用动效与拖宽：侧栏 / agent 面板两处同构（gsap 挤压开合 + pointer-capture 拖宽）。
 */

import type { RefObject } from 'react'
import { isUiMotionReduced } from '@renderer/lib/motion'
import gsap from 'gsap'
import { useEffect, useLayoutEffect } from 'react'

/**
 * @description 面板挤压式开合（gsap 宽度+透明度，内容定宽不被压扁）：挂载即置零，开合随 open 过渡。
 * @param ref 面板元素。
 * @param open 是否展开。
 * @param widthRef 展开宽度 ref（拖宽后动画取现值）。
 * @param onClosed 收起动画完成时调用，动画被打断时不调用。
 */
export function usePanelCollapse(
  ref: RefObject<HTMLElement | null>,
  open: boolean,
  widthRef: RefObject<number>,
  onClosed?: () => void,
): void {
  useLayoutEffect(() => {
    const el = ref.current
    if (!el)
      return
    gsap.set(el, { width: 0, opacity: 0 })
  }, [ref])
  useEffect(() => {
    const el = ref.current
    if (!el)
      return
    const tween = gsap.to(el, {
      width: open ? widthRef.current : 0,
      opacity: open ? 1 : 0,
      duration: isUiMotionReduced()
        ? 0
        : 0.22,
      ease: 'power2.out',
      overwrite: true,
      onComplete: open ? undefined : onClosed,
    })
    return () => {
      tween.kill()
    }
  }, [open, ref, widthRef, onClosed])
}

/**
 * @description 面板拖宽手势：pointer capture 把 move/up 定向到把手元素本身，拖出窗口/元素销毁都不留全局监听。
 *  期间直接写 style.width（不走 gsap），松手复位 resizing 标记——调用方以该标记冻结 fit/动画。
 * @param ev 把手 pointerdown 事件。
 * @param opts.resizeRef 在飞标记 ref（松手复位）。
 * @param opts.widthRef 当前宽度 ref（起始值取此，拖动同步写回）。
 * @param opts.setWidth React 宽度 setter。
 * @param opts.el 面板元素 ref（拖动直接写 style.width）。
 * @param opts.min / opts.max 宽度区间。
 * @param opts.dir 1=向右拖变宽（左栏右缘），-1=向左拖变宽（右栏左缘）。
 */
export function startPanelResize(
  ev: React.PointerEvent,
  opts: {
    resizeRef: RefObject<boolean>
    widthRef: RefObject<number>
    setWidth: (w: number) => void
    el: RefObject<HTMLElement | null>
    min: number
    max: number
    dir: 1 | -1
  },
): void {
  ev.preventDefault()
  ev.stopPropagation()
  const handle = ev.currentTarget
  handle.setPointerCapture(ev.pointerId)
  const startX = ev.clientX
  const startW = opts.widthRef.current
  opts.resizeRef.current = true
  const move = (e: Event) => {
    const w = Math.max(opts.min, Math.min(opts.max, startW + opts.dir * ((e as PointerEvent).clientX - startX)))
    opts.widthRef.current = w
    opts.setWidth(w)
    if (opts.el.current)
      opts.el.current.style.width = `${w}px`
  }
  const up = () => {
    handle.removeEventListener('pointermove', move)
    handle.removeEventListener('pointerup', up)
    opts.resizeRef.current = false
  }
  handle.addEventListener('pointermove', move)
  handle.addEventListener('pointerup', up)
}
