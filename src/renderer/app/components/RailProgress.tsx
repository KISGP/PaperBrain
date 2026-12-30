import { RailProgressBar, RailProgressRow } from '@renderer/app/components/RailProgressRow'
import { useRailProgress } from '@renderer/app/hooks/useRailProgress'
import { Button } from '@renderer/components/ui/Button'
import ScrollPane from '@renderer/components/ui/ScrollPane'
import { cn } from '@renderer/lib/cn'
import { Check, ChevronRight, CircleAlert } from 'lucide-react'
import { Popover } from 'radix-ui'
import { useCallback, useState } from 'react'

/**
 * @description 进度列表与折叠摘要共享同一组可见任务。
 */
type Progress = ReturnType<typeof useRailProgress>

function describe({ running, failed, partial, rows, ratio }: Progress) {
  return [
    '后台任务',
    running && `${running} 项进行中`,
    ratio !== null && `已知进度平均 ${Math.round(ratio * 100)}%`,
    failed && `${failed} 项失败`,
    partial && `${partial} 项部分失败`,
    !running && !failed && !partial && `${rows.length} 项已完成`,
  ].filter(Boolean).join('，')
}

function Heading({ progress }: { progress: Progress }) {
  const { running, failed, partial } = progress
  return (
    <>
      <span className="truncate font-medium">后台任务</span>
      {running > 0 && <span className="tabular-nums">{running}</span>}
      {failed + partial > 0 && (
        <span className={cn('ml-auto flex items-center gap-1 tabular-nums', failed ? 'text-danger-text' : 'text-want-text')}>
          <CircleAlert className="size-3" />
          {failed + partial}
          {' 项需处理'}
        </span>
      )}
      {!running && !failed && !partial && <Check className="ml-auto size-3.5 text-green" />}
    </>
  )
}

function TaskList({ progress, multiple, onNavigate }: {
  progress: Progress
  multiple: boolean
  onNavigate?: () => void
}) {
  return (
    <ScrollPane
      className={onNavigate ? 'max-h-[min(20rem,calc(var(--radix-popover-content-available-height)-2.5rem))]' : 'max-h-[min(11rem,30vh)]'}
      viewportClassName="max-h-[inherit] [&>div]:block!"
    >
      <ul aria-label="后台任务">
        {progress.rows.map(task => (
          <RailProgressRow key={task.id} task={task} multiple={multiple} onNavigate={onNavigate} />
        ))}
      </ul>
    </ScrollPane>
  )
}

export function RailProgressSection({ collapsed, onToggleCollapsed, allowMultipleExpanded }: {
  collapsed: boolean
  onToggleCollapsed: () => void
  allowMultipleExpanded: boolean
}) {
  const progress = useRailProgress()
  if (!progress.rows.length)
    return null
  const label = `${collapsed ? '展开' : '收起'}${describe(progress)}`
  return (
    <div className="flex-none px-2 pb-1">
      <Button
        type="button"
        variant="ghost"
        size="xs"
        className="h-6.5 w-full gap-1.5 px-1.5 text-muted transition-colors"
        aria-label={label}
        aria-expanded={!collapsed}
        title={label}
        onClick={onToggleCollapsed}
      >
        <ChevronRight className={cn('transition-transform duration-150 ease-out', !collapsed && 'rotate-90')} />
        <Heading progress={progress} />
      </Button>
      {collapsed
        ? progress.running > 0 && (
          <div className="mx-1.5 mt-0.5 mb-1">
            <RailProgressBar ratio={progress.ratio} label="后台任务进度" />
          </div>
        )
        : <TaskList progress={progress} multiple={allowMultipleExpanded} />}
    </div>
  )
}

function ProgressRing({ progress: { running, failed, partial, ratio } }: { progress: Progress }) {
  if (!running) {
    return failed || partial
      ? <CircleAlert className={failed ? 'text-danger-text' : 'text-want-text'} />
      : <Check className="size-5 text-green" />
  }
  return (
    <span className="relative grid size-6.5 place-items-center" aria-hidden="true">
      <svg
        className={cn('absolute inset-0 size-full -rotate-90', ratio === null && 'animate-spin')}
        viewBox="0 0 26 26"
        fill="none"
        strokeWidth="2.5"
      >
        <circle cx="13" cy="13" r="11.5" className="stroke-hairline" />
        <circle
          cx="13"
          cy="13"
          r="11.5"
          pathLength="100"
          strokeLinecap="round"
          strokeDasharray="100"
          strokeDashoffset={ratio === null
            ? 75
            : (1 - ratio) * 100}
          className="stroke-accent transition-[stroke-dashoffset] duration-200 ease-linear"
        />
      </svg>
      <span className="text-2xs font-medium text-text tabular-nums">
        {running > 99
          ? '99+'
          : running}
      </span>
      {failed + partial > 0 && <span className={cn('absolute -top-0.5 -right-0.5 size-2.5 rounded-full border-2 border-win', failed ? 'bg-danger' : 'bg-want')} />}
    </span>
  )
}

function ProgressPopover({ progress, multiple }: { progress: Progress, multiple: boolean }) {
  const [open, setOpen] = useState(false)
  const close = useCallback(() => setOpen(false), [])
  const label = describe(progress)
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <Button
          variant="ghost"
          type="button"
          className="h-8 w-full justify-center px-0 transition-colors hover:bg-active data-[state=open]:bg-active [&_svg]:size-6.5"
          aria-label={label}
          title={label}
        >
          <ProgressRing progress={progress} />
        </Button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          side="right"
          align="end"
          sideOffset={8}
          collisionPadding={8}
          aria-label="后台任务"
          className="z-50 w-64 max-w-(--radix-popover-content-available-width) rounded-lg border border-panel-border bg-panel p-1 shadow-pb-float transition-[opacity,translate] duration-150 ease-out outline-none starting:-translate-x-1 starting:opacity-0"
          tabIndex={-1}
          onOpenAutoFocus={(event) => {
            // 首个可操作元素可能是取消按钮，打开浮层时先聚焦容器。
            if (event.target instanceof HTMLElement) {
              event.preventDefault()
              event.target.focus()
            }
          }}
        >
          {progress.rows.length > 1 && (
            <div className="mx-2 flex h-7 items-center gap-1.5 border-b border-hairline text-xs text-muted">
              <Heading progress={progress} />
            </div>
          )}
          <TaskList progress={progress} multiple={multiple} onNavigate={close} />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}

export function RailProgressBadge({ allowMultipleExpanded }: { allowMultipleExpanded: boolean }) {
  const progress = useRailProgress()
  if (!progress.rows.length)
    return null
  return <ProgressPopover progress={progress} multiple={allowMultipleExpanded} />
}
