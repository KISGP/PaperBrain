import type { RefObject } from 'react'
import { useLayoutEffect } from 'react'

/** 各轨道（按 cacheKey）最近一次的游标几何，供卸载重挂后续接滑动起点。 */
const geometryCache = new Map<string, { x: number, y: number, w: number, h: number }>()

/**
 * @description 驱动 tab 轨道内的滑动指示条：测量当前项几何写入 cursor 的 transform 与尺寸，选中变化时经 CSS 过渡滑到新位置。
 * @param listRef 轨道容器 ref，须为 positioned（cursor 的 offsetParent）；其子级项元素须带 data-tab-id 标识。
 * @param cursorRef 指示条元素 ref，须为 listRef 容器的绝对定位子元素；被写入 width/height/transform，并以 data-initialized 门控过渡启用时机（首帧定位不播动画）。
 * @param activeId 当前选中项的 data-tab-id 值；为 undefined 时不做任何定位。
 * @param cacheKey 轨道标识；组件可能随父级条件渲染整棵重挂时（如搜索页 tabs 作为 prop 传入互斥面板），传入稳定标识使重挂游标以上次几何为起点滑向新位置而非瞬移。缺省不缓存。
 * @returns 无返回值；副作用为指示条几何写入与对轨道、当前项的 ResizeObserver 订阅（尺寸变化时重定位）。
 * @remarks 项元素与轨道容器之间不得存在 positioned 中间层，否则 offsetLeft/offsetTop 基准错位；测量在 useLayoutEffect 同帧完成，首帧不闪烁。「减少动效」档由全局 CSS 将过渡时长归零，指示条直接跳位。
 */
export function useTabIndicator(
  listRef: RefObject<HTMLElement | null>,
  cursorRef: RefObject<HTMLElement | null>,
  activeId: string | number | undefined,
  cacheKey?: string,
): void {
  useLayoutEffect(() => {
    const list = listRef.current
    const cursor = cursorRef.current
    if (!list || !cursor || activeId == null)
      return
    const item = list.querySelector<HTMLElement>(
      `[data-tab-id="${CSS.escape(String(activeId))}"]`,
    )
    if (!item)
      return

    const measure = () => ({
      x: item.offsetLeft,
      y: item.offsetTop,
      w: item.offsetWidth,
      h: item.offsetHeight,
    })
    const apply = (g: { x: number, y: number, w: number, h: number }): void => {
      cursor.style.width = `${g.w}px`
      cursor.style.height = `${g.h}px`
      cursor.style.transform = `translate(${g.x}px, ${g.y}px)`
    }

    const fresh = measure()
    const cached = cacheKey
      ? geometryCache.get(cacheKey)
      : undefined
    if (cached) {
      // 重挂续接：旧几何先落位并结算为基线（此刻过渡仍未启用），再开过渡滑向新位置
      apply(cached)
      void cursor.offsetWidth
      cursor.setAttribute('data-initialized', 'true')
      apply(fresh)
    }
    else {
      apply(fresh)
      // 首帧定位落定后的下一帧才允许过渡；属性由本 hook 独占写入，JSX 侧恒置 false 不回写
      requestAnimationFrame(() => {
        if (cursor.isConnected)
          cursor.setAttribute('data-initialized', 'true')
      })
    }
    if (cacheKey)
      geometryCache.set(cacheKey, fresh)

    const observer = new ResizeObserver(() => {
      const g = measure()
      apply(g)
      if (cacheKey)
        geometryCache.set(cacheKey, g)
    })
    observer.observe(list)
    observer.observe(item)
    return () => observer.disconnect()
  }, [listRef, cursorRef, activeId, cacheKey])
}
