/**
 * @description settle 纪律的共享原语：交互期测量不进 React 状态，静默后提交终值一次。
 * 与阅读器视口引擎（features/pdf/lib/viewportEngine.ts）同一纪律——挤压动画/窗口拖拽期间
 * 下游组件不逐帧重渲染，停稳后按终值重排一次；首次测得（0 → 有值）立即发布，首帧即有正确布局。
 */

import type { RefObject } from 'react'
import { useEffect, useState } from 'react'

/**
 * @description 宽度静默判定窗口：最后一次宽度变化后静默该时长即结算。
 */
const SETTLE_QUIET_MS = 130
/**
 * @description 小于该差值的宽度变化视为抖动（与阅读器引擎同一阈值）。
 */
const WIDTH_EPSILON = 0.5

/**
 * @description 观测元素宽度并按 settle 纪律发布：宽度连续变化期间（挤压动画 / 窗口拖拽）不发布，
 * 静默 quietMs 后提交终值一次；首次测得立即发布。
 * @param ref 需要测量宽度的元素引用。
 * @param quietMs 静默判定窗口。
 * @returns settled 宽度（未完成首测前为 0）。
 * @remarks 只消费终值的测量链用本钩子；需要交互期连续视觉呈现的链路（画布尺寸同步等）保持命令式逐帧同步。
 */
export function useSettledWidth<T extends HTMLElement>(ref: RefObject<T | null>, quietMs = SETTLE_QUIET_MS): number {
  const [width, setWidth] = useState(0)
  useEffect(() => {
    const el = ref.current
    if (!el)
      return
    let last = -1
    let timer = 0
    let measured = false
    const ro = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width ?? 0
      if (Math.abs(w - last) < WIDTH_EPSILON)
        return
      last = w
      window.clearTimeout(timer)
      if (!measured) {
        // 首测立即发布：首帧即有正确布局，不进静默窗口
        measured = true
        setWidth(w)
        return
      }
      timer = window.setTimeout(() => {
        timer = 0
        setWidth(prev => (Math.abs(prev - w) < WIDTH_EPSILON
          ? prev
          : w))
      }, quietMs)
    })
    ro.observe(el)
    return () => {
      ro.disconnect()
      window.clearTimeout(timer)
    }
  }, [ref, quietMs])
  return width
}
