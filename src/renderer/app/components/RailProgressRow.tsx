import { type RailTask } from '@renderer/app/hooks/useRailProgress'
import { Button } from '@renderer/components/ui/Button'
import { cn } from '@renderer/lib/cn'
import { useUiStore } from '@renderer/store/store'
import {
  BookOpen,
  Check,
  CircleAlert,
  Cloud,
  Copy,
  Download,
  FileInput,
  Image as ImageIcon,
  Languages,
  RotateCw,
  Rss,
  Search,
  X,
} from 'lucide-react'
import { memo, useState } from 'react'
import toast from 'react-hot-toast'

const icons = {
  'pdf': Download,
  'attachment-copy': Copy,
  'latex-copy': FileInput,
  'translate': Languages,
  'title-batch': Languages,
  'latex-engine': Download,
  'extract-model': Download,
  'library-index': Search,
  'figure': ImageIcon,
  'rss': Rss,
  'sync': Cloud,
  'zotero-import': BookOpen,
} satisfies Record<RailTask['kind'], typeof Download>

function getDestination(task: RailTask, multiple: boolean) {
  const { paperId, kind } = task
  if (paperId) {
    return () => {
      const ui = useUiStore.getState()
      ui.setView('list')
      ui.activatePaper(paperId, multiple)
    }
  }
  if (kind === 'library-index') {
    return () => {
      const ui = useUiStore.getState()
      ui.setView('search')
      ui.setSearchTab('local')
    }
  }
  if (kind === 'rss')
    return () => useUiStore.getState().setView('rss')
}

function ActionButton({ label, action, kind }: {
  label: string
  action: () => void | Promise<unknown>
  kind: 'cancel' | 'retry' | 'dismiss'
}) {
  const [pending, setPending] = useState(false)
  const Icon = kind === 'retry'
    ? RotateCw
    : X
  const run = async () => {
    setPending(true)
    try {
      await action()
    }
    catch (error) {
      toast.error(error instanceof Error
        ? error.message
        : String(error))
    }
    finally {
      setPending(false)
    }
  }
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon-xs"
      className="size-5 transition-colors hover:bg-active"
      title={label}
      aria-label={label}
      disabled={pending}
      onClick={() => void run()}
    >
      <Icon aria-hidden="true" className={cn(kind === 'retry' && pending && 'animate-spin')} />
    </Button>
  )
}

export function RailProgressBar({ ratio, label }: { ratio: number | null, label: string }) {
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuenow={ratio === null
        ? undefined
        : Math.round(ratio * 100)}
      className="h-0.75 overflow-hidden rounded-full bg-hairline"
    >
      {ratio === null
        ? <div className="h-full w-1/3 animate-rail-transfer rounded-full bg-accent app-motion-reduce:w-full app-motion-reduce:bg-accent/40" />
        : (
            <div
              className="h-full origin-left rounded-full bg-accent transition-transform duration-200 ease-linear"
              style={{ transform: `scaleX(${ratio})` }}
            />
          )}
    </div>
  )
}

export const RailProgressRow = memo(({ task, multiple, onNavigate }: {
  task: RailTask
  multiple: boolean
  onNavigate?: () => void
}) => {
  const { name, state, ratio, detail, cancel, retry } = task
  const failed = state === 'failed'
  const partial = state === 'partial'
  const done = state === 'completed'
  const Icon = failed
    ? CircleAlert
    : done ? Check : icons[task.kind]
  const navigate = getDestination(task, multiple)
  const title = [name, detail, task.hint].filter(Boolean).join(' · ')
  const label = (
    <>
      <Icon
        aria-hidden="true"
        className={cn('size-3.5 shrink-0 text-muted', failed && 'text-danger-text', done && 'text-green')}
      />
      <span className="min-w-0 flex-1 truncate">{name}</span>
      {failed || partial
        ? <span className={cn('shrink-0 text-xs', partial ? 'text-want-text' : 'text-danger-text')}>{partial ? '部分失败' : '失败'}</span>
        : !done && ratio !== null && (
            <span className="shrink-0 text-xs text-muted tabular-nums">
              {Math.round(ratio * 100)}
              %
            </span>
          )}
    </>
  )
  const labelClass = 'flex h-5 w-full min-w-0 items-center gap-1.5 text-left text-sm font-medium text-text'
  return (
    <li
      title={title}
      className={cn(
        'relative flex flex-col gap-1 rounded-md p-1.5',
        onNavigate && 'gap-1.5 p-2',
        navigate && 'hover:bg-hover',
        done && 'animate-rail-complete app-motion-reduce:animate-none',
      )}
    >
      {navigate
        ? (
            <Button
              variant="ghost"
              type="button"
              className={cn(labelClass, 'px-0 transition-colors after:absolute after:inset-0 hover:bg-transparent [&_svg]:size-3.5')}
              onClick={() => {
                navigate()
                onNavigate?.()
              }}
            >
              {label}
            </Button>
          )
        : <div className={labelClass}>{label}</div>}
      {!state && (
        <div className="pointer-events-none">
          <RailProgressBar ratio={ratio} label={name} />
        </div>
      )}
      <div className="flex h-5 items-center gap-1.5 text-xs tabular-nums">
        <span className={cn('min-w-0 flex-1 truncate text-muted', done && 'text-green')}>
          {detail}
        </span>
        {cancel && (
          <span className="relative flex">
            <ActionButton kind="cancel" label="取消" action={cancel} />
          </span>
        )}
        {(failed || partial) && (
          <span className="relative flex gap-0.5">
            {retry && <ActionButton kind="retry" label="重试" action={retry} />}
            <ActionButton kind="dismiss" label="关闭" action={() => useUiStore.getState().dismissRailProgressRow(task.id)} />
          </span>
        )}
      </div>
    </li>
  )
})
