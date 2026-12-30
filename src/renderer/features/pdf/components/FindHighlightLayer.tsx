/**
 * @description 查找命中覆盖层：SVG 绘制全部命中与当前命中（不拦截指针，保证文字可选中）；
 * 渲染页传 DOM 精确 quads，占位页传 worker 近似 quads，坐标均为页尺寸归一化。
 */

import { type Rect } from '@renderer/lib/pageGeometry'
import { FindHighlightLayer as skin } from '@renderer/themes/parts/pdf'

/**
 * @description hits：本页逐命中的 quads 组；activeIndex：当前命中的序号（越界/负值视为无当前高亮）。
 */
export default function FindHighlightLayer({
  hits,
  activeIndex,
  size,
}: {
  hits: Rect[][] | null
  activeIndex: number
  size: { w: number, h: number }
}) {
  if (!hits || hits.length === 0)
    return null
  const sw = size.w || 600
  const sh = size.h || 800
  const active = activeIndex >= 0 && activeIndex < hits.length
  const quadsPath = (quads: Rect[]): string =>
    quads.map(q => `M${q.x * sw} ${q.y * sh}h${q.w * sw}v${q.h * sh}h${-q.w * sw}Z`).join('')
  return (
    <svg
      className="pointer-events-none absolute inset-0 z-0"
      width="100%"
      height="100%"
      viewBox={`0 0 ${sw} ${sh}`}
      preserveAspectRatio="none"
    >
      {hits.map((quads, i) => {
        if (active && i === activeIndex)
          return null
        const path = quadsPath(quads)
        return <path key={path} d={path} fillRule="nonzero" className={skin.path} />
      })}
      {/* 当前命中最后绘制置顶：深色不被同页其余命中叠色 */}
      {active
        ? (
            <path
              d={quadsPath(hits[activeIndex])}
              fillRule="nonzero"
              className={skin.path2}
            />
          )
        : null}
    </svg>
  )
}
