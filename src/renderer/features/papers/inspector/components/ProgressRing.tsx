import type { Paper, PaperPatch } from '@shared/types'
// 阅读进度：圆环徽标 + 百分比；点击弹迷你滑杆气泡即时设置（松手回写 progress 0..1）。
// 手动优先：拖过即标记 manual（手动值为下限，自动估算高于时抬升），气泡内提供「恢复自动估算」。
import type React from 'react'
import { useEffect, useRef, useState } from 'react'
import toast from 'react-hot-toast'
import { Button } from '@/components/ui/Button'

export default function ProgressRing({
  paper,
  onPatch,
}: {
  paper: Paper
  onPatch: (id: string, patch: PaperPatch) => void
}) {
  const pct = Math.round((paper.progress ?? 0) * 100)
  const [valueState, setValueState] = useState({
    paperId: paper.id,
    progress: paper.progress,
    value: pct,
  })
  const val = valueState.paperId === paper.id && valueState.progress === paper.progress
    ? valueState.value
    : pct
  const [open, setOpen] = useState(false)
  const wrapRef = useRef<HTMLDivElement>(null)
  const timerRef = useRef<number | null>(null)

  useEffect(() => () => {
    if (timerRef.current)
      clearTimeout(timerRef.current)
  }, [])

  useEffect(() => {
    if (!open)
      return
    const onDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node))
        setOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [open])

  const onChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const v = Number(e.target.value)
    setValueState({ paperId: paper.id, progress: paper.progress, value: v })
    if (timerRef.current)
      window.clearTimeout(timerRef.current)
    timerRef.current = window.setTimeout(onPatch, 250, paper.id, { progress: v / 100 })
  }

  /** 弃用手动值：主进程按阅读证据重算自动进度并经 reading-progress-changed 广播刷新 */
  const resetToAuto = async () => {
    try {
      await window.api.resetReadingProgress(paper.id)
      setOpen(false)
    }
    catch (e) {
      toast.error(String((e as Error)?.message || e))
    }
  }

  const R = 7
  const C = 2 * Math.PI * R
  const dash = (val / 100) * C

  return (
    <div ref={wrapRef} className="relative flex flex-none items-center">
      <Button
        variant="ghost"
        type="button"
        title={`阅读进度 ${val}%`}
        aria-label={`阅读进度 ${val}%`}
        onClick={() => setOpen(o => !o)}
        className="flex h-5 cursor-pointer items-center gap-1 rounded border-0 bg-transparent px-1 py-0.5 text-xs text-muted hover:bg-hover hover:text-text"
      >
        <svg width="16" height="16" viewBox="0 0 18 18" className="flex-none -rotate-90">
          <circle cx="9" cy="9" r={R} fill="none" stroke="var(--color-hairline)" strokeWidth="2.5" />
          <circle
            cx="9"
            cy="9"
            r={R}
            fill="none"
            stroke="var(--color-accent)"
            strokeWidth="2.5"
            strokeLinecap="round"
            strokeDasharray={`${dash} ${C}`}
            className="transition-[stroke-dasharray] duration-200"
          />
        </svg>
        <span className="w-8 shrink-0 text-right tabular-nums">
          {val}
          %
        </span>
      </Button>
      {open
        ? (
            <div className="absolute right-0 top-full z-20 mt-1 w-44 rounded-md border border-panel-border bg-panel p-2.5 shadow-pb-md">
              <div className="mb-1.5 flex items-center justify-between text-xs text-muted">
                <span>阅读进度</span>
                <span className="tabular-nums text-text">
                  {val}
                  %
                </span>
              </div>
              <input
                type="range"
                min={0}
                max={100}
                step={1}
                value={val}
                autoFocus
                aria-label="阅读进度"
                onChange={onChange}
                className="h-1 w-full cursor-pointer accent-accent"
              />
              <Button
                variant="ghost"
                type="button"
                onClick={() => void resetToAuto()}
                className="mt-1.5 h-5 w-full cursor-pointer rounded text-xs text-muted hover:bg-hover hover:text-text"
              >
                恢复自动估算
              </Button>
            </div>
          )
        : null}
    </div>
  )
}
