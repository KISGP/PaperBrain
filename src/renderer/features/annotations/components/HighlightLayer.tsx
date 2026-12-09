/**
 * @description 批注高亮层：SVG 绘制高亮与下划线与画笔笔迹；由 pdf/PageView 置于文本层之前。
 * 高亮层（不拦截指针，保证文字可选中）：每条批注的所有行矩形合成一条 path，
 * 重叠处只按一次半透明填充，避免出现深色“重复/重叠”带；选中时描蓝边。
 */

import { type PageAnnotationOverlay } from '@renderer/features/annotations/hooks/useAnnotationOverlay'
import { hexToRgba, underlinePath } from '@renderer/lib/pageGeometry'
import { DEFAULT_PEN_STROKE, DEFAULT_PEN_WIDTH, inkStrokeD } from '@renderer/lib/penStroke'
import { DEFAULT_ANN_COLOR } from '@shared/lib/annColors'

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
            // 画笔：每段各笔画按段内笔型快照确定性重放轮廓，全部合成一条 path（重叠处只按一次填充）；
            // 选中时沿轮廓描一圈暗边作为选中指示（笔迹本身实色，不做透明度变化）
            if (a.kind === 'ink') {
              const d = (a.segments ?? [])
                .filter(s => s.page === pageNumber && s.points?.length)
                .flatMap(s =>
                  s.points!.map(stroke =>
                    inkStrokeD(
                      stroke,
                      s.width ?? DEFAULT_PEN_WIDTH,
                      sw,
                      sh,
                      s.pen ?? DEFAULT_PEN_STROKE,
                      true,
                    ),
                  ),
                )
                .join('')
              if (!d)
                return null
              return (
                <path
                  key={flashKey2}
                  className={flashCls}
                  d={d}
                  fillRule="nonzero"
                  fill={a.color || DEFAULT_ANN_COLOR}
                  stroke={sel ? 'rgba(0,0,0,0.35)' : undefined}
                  strokeWidth={sel ? 1.5 : undefined}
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
