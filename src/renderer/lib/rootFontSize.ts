/**
 * @description 实际生效的根字号测量。系统级文字缩放（Windows「文本大小」等）作用于根元素字号的使用值：
 * CSS rem 按使用值解析，而 getComputedStyle(html).fontSize 返回的仍是不含缩放的指定值，
 * 两条链路由此出现两套基准。此处用 100rem 定宽探针元素实测使用值，供 JS 侧 rem→px 换算与
 * 轨道尺寸计算对齐 CSS 布局。
 */

let probe: HTMLDivElement | null = null
let cached = 0
const listeners = new Set<() => void>()
let observer: ResizeObserver | null = null

/**
 * @description 读取探针实测根字号：探针宽 100rem，实测宽度 ÷ 100 即使用值字号。
 * @param el 探针元素。
 * @returns 根字号像素值；探针尚不可测时回落 getComputedStyle 读数。
 */
function measure(el: HTMLDivElement): number {
  const w = el.getBoundingClientRect().width / 100
  if (w > 0)
    return w
  return Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || 16
}

/**
 * @description 确保探针元素存在并挂 ResizeObserver：探针宽度随根字号使用值变化，
 * 变化时刷新缓存并通知订阅者。
 * @returns 探针元素。
 */
function ensureProbe(): HTMLDivElement {
  if (probe)
    return probe
  const el = document.createElement('div')
  el.style.cssText
    = 'position:fixed;left:-9999px;top:0;width:100rem;height:0;visibility:hidden;pointer-events:none;'
  document.documentElement.appendChild(el)
  observer = new ResizeObserver(() => {
    cached = measure(el)
    for (const cb of listeners) cb()
  })
  observer.observe(el)
  probe = el
  return el
}

/**
 * @description 当前实际生效的根字号（px），含系统文字缩放；结果缓存，由 ResizeObserver 维持新鲜。
 * @returns 根字号像素值。
 * @remarks 系统文字缩放开启时该值大于 getComputedStyle(html).fontSize；rem→px 换算必须用本值
 * 才能与 CSS 布局一致。
 */
export function usedRootFontSize(): number {
  if (cached > 0)
    return cached
  cached = measure(ensureProbe())
  return cached
}

/**
 * @description 订阅根字号使用值变化（应用字号设置、系统文字缩放变更均触发）。
 * @param cb 变化回调。
 * @returns 取消订阅函数。
 */
export function onUsedRootFontSizeChange(cb: () => void): () => void {
  ensureProbe()
  listeners.add(cb)
  return () => {
    listeners.delete(cb)
  }
}
