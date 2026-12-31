import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@renderer/components/ui/Tooltip'
import { usePaperWindowRev } from '@renderer/features/papers/store/windowRev'
import { cn } from '@renderer/lib/cn'
import { ReadingCurve as skin } from '@renderer/themes/parts/papers'
import { readingRangeOf } from '@shared/lib/reading'
import { createContext, memo, type ReactNode, use, useId, useMemo, useState } from 'react'

const ReadingDatesContext = createContext<string[]>([])

export function ReadingDatesProvider({ range, children }: { range: unknown, children: ReactNode }) {
  const calendar = usePaperWindowRev(s => s.readingDates)
  const dates = useMemo(() => calendar.slice(-readingRangeOf(range)), [calendar, range])
  return <ReadingDatesContext value={dates}>{children}</ReadingDatesContext>
}

/**
 * @description 列表按分钟展示累计时长，不足一分钟显示秒数。悬停时保留秒数。
 */
export function readingDuration(seconds: number, precise = false): string {
  const hours = Math.floor(seconds / 3600)
  const minutes = Math.floor(seconds / 60) % 60
  const parts = []
  if (hours)
    parts.push(`${hours}小时`)
  if (minutes)
    parts.push(`${minutes}分钟`)
  if (!parts.length || (precise && seconds % 60))
    parts.push(`${seconds % 60}秒`)
  return parts.join('')
}

export const ReadingCurve = memo(({ days }: { days: Record<string, number> }) => {
  const dates = use(ReadingDatesContext)
  return <CurvePlot key={dates.length} days={days} dates={dates} />
})

function CurvePlot({ days, dates }: { days: Record<string, number>, dates: string[] }) {
  const gradientId = useId()
  const [hover, setHover] = useState<number | null>(null)
  const last = dates.length - 1
  const curve = useMemo(() => {
    const values = dates.map(day => days[day] ?? 0)
    const peak = Math.max(...values)
    if (!peak)
      return null
    const heights = values.map(value => 24 - value / peak * 22)
    let path = `M0 ${heights[0]}`
    // 两个控制点共用相邻日期的中线，曲线不越过端点，也不会在零值之间产生峰值。
    for (let i = 1; i < heights.length; i++) {
      const mid = i * 10 - 5
      path += ` C${mid} ${heights[i - 1]} ${mid} ${heights[i]} ${i * 10} ${heights[i]}`
    }
    return { values, heights, path }
  }, [dates, days])

  if (!curve)
    return null

  return (
    <TooltipProvider delayDuration={100}>
      <Tooltip disableHoverableContent>
        <TooltipTrigger asChild>
          <div
            role="img"
            aria-label={`近 ${dates.length} 天阅读记录`}
            className={cn('relative h-6.5 w-full', skin.accent)}
            onPointerMove={(event) => {
              const rect = event.currentTarget.getBoundingClientRect()
              if (rect.width)
                setHover(Math.min(last, Math.max(0, Math.round((event.clientX - rect.left) * last / rect.width))))
            }}
            onPointerLeave={() => setHover(null)}
          >
            <svg className="size-full overflow-visible" viewBox={`0 0 ${last * 10} 26`} preserveAspectRatio="none" aria-hidden="true">
              <defs>
                <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
                  <stop stopColor="currentColor" stopOpacity={0.35} />
                  <stop offset="1" stopColor="currentColor" stopOpacity={0.04} />
                </linearGradient>
              </defs>
              <path d={`${curve.path} L${last * 10} 24 H0 Z`} fill={`url(#${gradientId})`} />
              <path d={curve.path} fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" vectorEffect="non-scaling-stroke" />
            </svg>
            {hover !== null && (
              <span
                aria-hidden="true"
                className={cn('pointer-events-none absolute -translate-1/2', skin.label)}
                style={{ left: `${hover / last * 100}%`, top: `${curve.heights[hover] / 26 * 100}%` }}
              />
            )}
          </div>
        </TooltipTrigger>
        {hover !== null && (
          <TooltipContent className={skin.TooltipContent}>
            {`${dates[hover]} · ${readingDuration(curve.values[hover], true)}`}
          </TooltipContent>
        )}
      </Tooltip>
    </TooltipProvider>
  )
}
