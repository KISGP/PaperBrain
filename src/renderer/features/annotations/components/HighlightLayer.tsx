/**
 * @description 批注高亮层：SVG 绘制高亮与下划线与画笔笔迹；由 pdf/PageView 置于文本层之前。
 * 高亮层不拦截指针，保证文字可选中；画笔的选中边界由页内控件层绘制。
 */

import { type PageAnnotationOverlay } from '@renderer/features/annotations/hooks/useAnnotationOverlay'
import { hexToRgba, underlinePath } from '@renderer/lib/pageGeometry'
import { DEFAULT_PEN_STROKE, DEFAULT_PEN_WIDTH, inkStrokeD } from '@renderer/lib/penStroke'
import { DEFAULT_ANN_COLOR } from '@shared/lib/annColors'
import { type AnnotationSegment } from '@shared/types'
import { useMemo } from 'react'

function InkPath({ segments, pageNumber, width, height, color, className, pathKey }: {
  segments?: AnnotationSegment[] | null
  pageNumber: number
  width: number
  height: number
  color?: string
  className?: string
  pathKey: string
}) {
  // 合成一条路径，重叠处只填充一次。改色和定位闪烁沿用已有轮廓。
  const d = useMemo(() => segments
    ?.filter(s => s.page === pageNumber && s.points?.length)
    .flatMap(s => s.points!.map(stroke =>
      inkStrokeD(stroke, s.width ?? DEFAULT_PEN_WIDTH, width, height, s.pen ?? DEFAULT_PEN_STROKE, true),
    ))
    .join(''), [segments, pageNumber, width, height])
  if (!d)
    return null
  return <path key={pathKey} className={className} d={d} fillRule="nonzero" fill={color || DEFAULT_ANN_COLOR} />
}

/**
 * @description size：页面当前渲染尺寸（归一化 quads → 像素路径）；pageNumber：本页页码（ink 段过滤用）；flashId/flashKey：跳转定位闪烁提示。
 */
export default function HighlightLayer({
  ov,
  size,
  pageNumber,
  flashId,
  flashKey,
}: {
  ov: PageAnnotationOverlay
  size: { w: number, h: number }
  pageNumber: number
  flashId?: string
  flashKey?: number
}) {
  const { showAnns, annotations, dragQuads, quadsFor, activeId } = ov
  return (
    <>
      {showAnns && (
        <svg
          className="pointer-events-none absolute inset-0 z-0"
          width="100%"
          height="100%"
          viewBox={`0 0 ${size.w || 600} ${size.h || 800}`}
          preserveAspectRatio="none"
        >
          {annotations.map((a) => {
            const qs = dragQuads && dragQuads.id === a.id
              ? dragQuads.quads
              : quadsFor(a)
            if (!qs.length || a.kind === 'text')
              return null
            const sw = size.w || 600
            const sh = size.h || 800
            const sel = activeId === a.id
            const flashing = flashId === a.id
            const flashCls = flashing ? 'ann-flash' : undefined
            const flashKey2 = a.id + (flashing
              ? `-f${flashKey ?? 0}`
              : '')
            if (a.kind === 'ink') {
              return (
                <InkPath
                  key={a.id}
                  pathKey={flashKey2}
                  segments={ov.inkMovePreview?.id === a.id
                    ? ov.inkMovePreview.segments
                    : a.segments}
                  pageNumber={pageNumber}
                  width={sw}
                  height={sh}
                  className={flashCls}
                  color={a.color}
                />
              )
            }
            // 下划线：每条 quad 画一段底边线（直线/波浪），实色不透明；几何与高亮同源
            if (a.kind === 'underline') {
              const style = a.style === 'squiggly'
                ? 'squiggly'
                : 'straight'
              return (
                <g key={flashKey2} className={flashCls}>
                  {qs.map((q) => {
                    const { d, th } = underlinePath(q, sw, sh, style, sel)
                    return (
                      <path
                        key={`${q.x}-${q.y}-${q.w}-${q.h}`}
                        d={d}
                        fill="none"
                        stroke={a.color || DEFAULT_ANN_COLOR}
                        strokeWidth={th}
                        strokeLinecap="round"
                      />
                    )
                  })}
                </g>
              )
            }
            // 高亮：行矩形合成一条 path，重叠处只按一次半透明填充（避免深色“重复/重叠”带）；选中时加深
            const d = qs
              .map(q => `M${q.x * sw} ${q.y * sh}h${q.w * sw}v${q.h * sh}h${-q.w * sw}Z`)
              .join('')
            return (
              <path
                // flashKey 变化时重挂载 path，让同一批注的闪烁动画可重复触发
                key={flashKey2}
                className={flashCls}
                d={d}
                fillRule="nonzero"
                fill={hexToRgba(a.color || DEFAULT_ANN_COLOR, sel ? 0.42 : 0.3)}
              />
            )
          })}
        </svg>
      )}
    </>
  )
}
