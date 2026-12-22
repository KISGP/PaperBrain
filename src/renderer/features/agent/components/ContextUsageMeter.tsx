/**
 * @description ACP 上下文用量入口：显示紧凑占比，并展开当前会话容量与可选成本。
 */

import { Button } from '@renderer/components/ui/Button'
import { type AgentContextUsage } from '@shared/types'
import { useEffect, useId, useRef, useState } from 'react'

function tokenCount(value: number): string {
  return new Intl.NumberFormat().format(value)
}

/**
 * @description agent 输入卡底栏的上下文用量入口。
 * @param usage 当前 ACP 会话用量快照。
 * @returns 紧凑占比按钮与按需展开的容量详情。
 */
export function ContextUsageMeter({ usage }: { usage: AgentContextUsage }) {
  const [open, setOpen] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)
  const detailsId = useId()
  const percent = Math.round(usage.used / usage.size * 100)
  const ringPercent = Math.min(100, Math.max(0, percent))
  const circumference = 2 * Math.PI * 9

  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node))
        setOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape')
        setOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [])

  return (
    <div ref={rootRef} className="relative">
      <Button
        variant="ghost"
        type="button"
        aria-label={`上下文使用率 ${percent}%`}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={detailsId}
        onClick={() => setOpen(value => !value)}
        className="flex h-6.5 cursor-pointer items-center gap-1 rounded-full px-2 text-[12px] text-muted transition-colors hover:bg-text/8 hover:text-text aria-expanded:bg-text/8 aria-expanded:text-text"
        title="查看上下文用量"
      >
        <svg viewBox="0 0 24 24" className="size-4 flex-none -rotate-90" aria-hidden="true">
          <circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" strokeWidth="2.5" className="text-faint/40" />
          <circle
            cx="12"
            cy="12"
            r="9"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.5"
            strokeDasharray={circumference}
            strokeDashoffset={circumference * (1 - ringPercent / 100)}
            strokeLinecap="round"
            className="text-accent"
          />
        </svg>
        <span>
          {percent}
          %
        </span>
      </Button>
      {open && (
        <div
          id={detailsId}
          role="dialog"
          aria-label="上下文用量详情"
          className="shadow-float absolute right-0 bottom-full z-40 mb-2 w-60 max-w-[calc(100vw-2rem)] rounded-xl border border-panel-border bg-panel p-3 text-xs"
        >
          <div className="mb-2 font-semibold text-text">上下文用量</div>
          <div className="flex items-center justify-between gap-3 py-0.5 text-muted">
            <span>已使用</span>
            <span className="text-text tabular-nums">
              {tokenCount(usage.used)}
              {' tokens'}
            </span>
          </div>
          <div className="flex items-center justify-between gap-3 py-0.5 text-muted">
            <span>窗口容量</span>
            <span className="text-text tabular-nums">
              {tokenCount(usage.size)}
              {' tokens'}
            </span>
          </div>
          <div className="flex items-center justify-between gap-3 py-0.5 text-muted">
            <span>使用率</span>
            <span className="text-text tabular-nums">
              {percent}
              %
            </span>
          </div>
          {usage.cost && (
            <div className="mt-2 flex items-center justify-between gap-3 border-t border-hairline pt-2 text-muted">
              <span>累计成本</span>
              <span className="text-text tabular-nums">
                {usage.cost.amount.toLocaleString(undefined, { maximumFractionDigits: 6 })}
                {' '}
                {usage.cost.currency}
              </span>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
