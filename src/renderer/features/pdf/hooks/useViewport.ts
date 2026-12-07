/**
 * @description 视口引擎的 React 订阅门面：组件按切片订阅 settled 状态，测量扰动不再触发整树重渲染。
 */

import { type PageBitmapState, type PdfViewportEngine, type ViewportState } from '@renderer/features/pdf/lib/viewportEngine'
import { useStore } from 'zustand'

/**
 * @description 按切片订阅视口状态：切片须返回原始值或稳定引用，否则严格相等比较不过关会造成多余重渲染。
 */
export function useViewport<T>(engine: PdfViewportEngine, selector: (s: ViewportState) => T): T {
  return useStore(engine.store, selector)
}

/**
 * @description 按页订阅位图状态（未渲染过的页返回 undefined；仅该页位图推进时触发本组件更新）。
 */
export function usePageBitmapState(engine: PdfViewportEngine, page: number): PageBitmapState | undefined {
  return useStore(engine.store, s => s.bitmaps[page])
}
