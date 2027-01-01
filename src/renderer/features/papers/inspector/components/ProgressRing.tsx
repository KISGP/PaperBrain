/**
 * @description 阅读进度：圆环徽标 + 百分比；点击弹迷你滑杆气泡即时设置（松手回写 progress 0..1）。
 * 手动优先：拖过即标记 manual（手动值为下限，自动估算高于时抬升），气泡内提供「恢复自动估算」。
 */

import { Button } from '@renderer/components/ui/Button'
import Slider from '@renderer/components/ui/Slider'
import { cn } from '@renderer/lib/cn'
import { ProgressRing as skin } from '@renderer/themes/parts/papers'
import Surface from '@renderer/themes/Surface'
import { type Paper, type PaperPatch } from '@shared/types'
import { RotateCcw } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import toast from 'react-hot-toast'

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

  const onChange = (v: number) => {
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
        size="xs"
        title={`阅读进度 ${val}%`}
        aria-label={`阅读进度 ${val}%`}
        onClick={() => setOpen(o => !o)}
        className={cn('h-5', skin.action)}
      >
        <svg width="16" height="16" viewBox="0 0 18 18" className={cn('flex-none', skin.svg)}>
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
            className={skin.circle}
          />
        </svg>
        <span className={cn('w-8 shrink-0 text-right', skin.label)}>
          {val}
          %
        </span>
      </Button>
      {open
        ? (
            <div className={cn('absolute top-full right-0 z-20 w-44', skin.container)}>
              <Surface variant="popover" />
              <div className={cn('flex items-center justify-between', skin.secondary)}>
                <span>阅读进度</span>
                <span className={skin.label2}>
                  {val}
                  %
                </span>
              </div>
              <Slider
                value={val}
                min={0}
                max={100}
                step={1}
                onChange={onChange}
                label="阅读进度"
              />
              <Button
                variant="ghost"
                type="button"
                size="xs"
                onClick={() => void resetToAuto()}
                className={cn('h-5 w-full', skin.action2)}
              >
                <RotateCcw />
                恢复自动估算
              </Button>
            </div>
          )
        : null}
    </div>
  )
}
