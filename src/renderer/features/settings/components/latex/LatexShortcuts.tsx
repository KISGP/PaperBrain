import * as DropdownMenu from '@radix-ui/react-dropdown-menu'
import { useApp } from '@renderer/app/hooks/useApp'
import { Button } from '@renderer/components/ui/Button'
import { Kbd, KbdGroup } from '@renderer/components/ui/Kbd'
import { ModalPresence } from '@renderer/components/ui/ModalShell'
import ConfirmDialog from '@renderer/components/widget/ConfirmDialog'
import { displayLatexKey, findLatexKeyConflicts, latexShortcutPlatform, latexStrokeFromEvent } from '@renderer/features/latex/lib/latexShortcutKeys'
import { GroupCaption } from '@renderer/features/settings/ui'
import { cn } from '@renderer/lib/cn'
import { saveSetting } from '@renderer/lib/settings'
import { defaultLatexShortcut, effectiveLatexShortcut, isLatexShortcutKey, LATEX_SHORTCUT_ACTIONS, type LatexShortcutDiff, type LatexShortcutId, normalizeLatexShortcutDiff } from '@shared/lib/latexShortcuts'
import { MoreHorizontal, RotateCcw, X } from 'lucide-react'
import { Fragment, useCallback, useEffect, useRef, useState } from 'react'
import toast from 'react-hot-toast'

interface PendingBinding {
  id: LatexShortcutId
  key: string
  reset: boolean
  conflicts: ReturnType<typeof findLatexKeyConflicts>
}

function ShortcutKeys({ value, platform }: {
  value: string | null
  platform: ReturnType<typeof latexShortcutPlatform>
}) {
  if (!value)
    return <span className="text-xs text-faint">未绑定</span>
  const strokes = displayLatexKey(value, platform).split(' 然后 ')
  return (
    <span className="inline-flex flex-wrap items-center gap-1">
      {strokes.map((stroke, index) => (
        <Fragment key={strokes.slice(0, index + 1).join(' ')}>
          {index > 0 && <span className="text-xs text-faint" aria-hidden>→</span>}
          <KbdGroup>
            {stroke.split('+').map((key, keyIndex) => (
              <Fragment key={key}>
                {keyIndex > 0 && <span className="text-xs text-faint" aria-hidden>+</span>}
                <Kbd>{key}</Kbd>
              </Fragment>
            ))}
          </KbdGroup>
        </Fragment>
      ))}
    </span>
  )
}

/**
 * @description LaTeX 设置中的快捷键录制、冲突确认和恢复默认。
 */
export default function LatexShortcutsCard() {
  const { settings } = useApp()
  const diff = normalizeLatexShortcutDiff(settings.latexShortcuts)
  const platform = latexShortcutPlatform()
  const [recording, setRecording] = useState<LatexShortcutId | null>(null)
  const [first, setFirst] = useState<string | null>(null)
  const firstRef = useRef<string | null>(null)
  const recordingRowRef = useRef<HTMLDivElement>(null)
  const [hint, setHint] = useState<string | null>(null)
  const [pending, setPending] = useState<PendingBinding | null>(null)
  const [saving, setSaving] = useState(false)

  const stopRecording = useCallback(() => {
    setRecording(null)
    setFirst(null)
    firstRef.current = null
    setHint(null)
  }, [])

  const save = useCallback(async (next: LatexShortcutDiff) => {
    setSaving(true)
    try {
      if (await saveSetting({ latexShortcuts: next }))
        setPending(null)
    }
    finally {
      setSaving(false)
    }
  }, [])

  const apply = useCallback((binding: PendingBinding) => {
    const next = { ...diff }
    for (const id of binding.conflicts.actions)
      next[id] = null
    if (binding.reset || binding.key === defaultLatexShortcut(binding.id, platform))
      delete next[binding.id]
    else
      next[binding.id] = binding.key
    void save(next)
  }, [diff, platform, save])

  const propose = useCallback((id: LatexShortcutId, key: string, reset = false) => {
    stopRecording()
    const conflicts = findLatexKeyConflicts(diff, id, key, platform)
    if (conflicts.reserved) {
      toast.error('该键位由 LaTeX 工作区的保存或搜索使用')
      return
    }
    const binding = { id, key, reset, conflicts }
    if (conflicts.actions.length || conflicts.native.length)
      setPending(binding)
    else
      apply(binding)
  }, [apply, diff, platform, stopRecording])

  useEffect(() => {
    if (recording)
      recordingRowRef.current?.focus({ preventScroll: true })
  }, [recording])

  useEffect(() => {
    if (!recording)
      return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing || event.repeat)
        return
      if (event.key === 'Tab' && !event.ctrlKey && !event.altKey && !event.metaKey)
        return
      if (
        event.target instanceof HTMLElement
        && event.target.closest('[data-shortcut-recording-control]')
        && (event.key === 'Enter' || event.key === ' ')
        && !event.ctrlKey && !event.altKey && !event.metaKey
      ) {
        return
      }
      event.preventDefault()
      event.stopImmediatePropagation()
      if (event.key === 'Escape') {
        stopRecording()
        return
      }
      const stroke = latexStrokeFromEvent(event, platform)
      if (!stroke)
        return
      const key = firstRef.current
        ? `${firstRef.current} ${stroke}`
        : stroke
      if (!isLatexShortcutKey(key)) {
        setHint('第一步需包含 Ctrl、Cmd、Alt 或 Meta')
        return
      }
      if (firstRef.current) {
        propose(recording, key)
        return
      }
      firstRef.current = stroke
      setFirst(stroke)
      setHint(null)
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [
    recording,
    platform,
    propose,
    stopRecording,
  ])

  const renderGroup = (group: 'edit' | 'insert') => (
    <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,15.5rem),1fr))] gap-x-6">
      {LATEX_SHORTCUT_ACTIONS.filter(action => action.group === group).map((action) => {
        const value = effectiveLatexShortcut(diff, action.id, platform)
        const active = recording === action.id
        return (
          <div
            key={action.id}
            ref={active ? recordingRowRef : undefined}
            tabIndex={active
              ? -1
              : undefined}
            className={cn(
              'group flex min-h-11 min-w-0 items-center py-1.5',
              active && 'rounded-md bg-hover px-2 ring-1 ring-accent-line outline-none ring-inset',
            )}
          >
            {active
              ? (
                  <div className="flex w-full min-w-0 items-center gap-1.5">
                    <span
                      className="flex min-w-0 flex-1 items-center gap-2 text-xs text-accent"
                      role="status"
                      aria-live="polite"
                      title={hint ?? (first ? '继续输入第二步，或完成单次组合' : '按下快捷键，Esc 取消')}
                    >
                      <span className="sr-only">
                        {action.label}
                        ，正在录制
                      </span>
                      {hint
                        ? <span className="truncate">{hint}</span>
                        : first
                          ? (
                              <>
                                <ShortcutKeys value={first} platform={platform} />
                                <span className="shrink-0 text-muted">等待第二步</span>
                              </>
                            )
                          : <span>按下快捷键…</span>}
                    </span>
                    {first && !hint && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        data-shortcut-recording-control
                        title="完成单次组合"
                        aria-label={`完成「${action.label}」快捷键录制`}
                        onClick={() => propose(action.id, first)}
                      >
                        完成
                      </Button>
                    )}
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      data-shortcut-recording-control
                      title="取消录制（Esc）"
                      aria-label="取消快捷键录制"
                      onClick={stopRecording}
                    >
                      <X />
                    </Button>
                  </div>
                )
              : (
                  <div className="flex w-full min-w-0 flex-wrap items-center justify-between gap-x-2 gap-y-1">
                    <span className="text-base text-text">{action.label}</span>
                    <div className="flex min-w-0 items-center gap-1">
                      <Button
                        type="button"
                        variant="ghost"
                        disabled={saving}
                        title={displayLatexKey(value, platform)}
                        aria-label={`录制「${action.label}」快捷键，当前 ${displayLatexKey(value, platform)}`}
                        className="h-auto min-h-6 min-w-0 p-0 whitespace-normal hover:bg-transparent"
                        onClick={() => {
                          stopRecording()
                          setRecording(action.id)
                        }}
                      >
                        <ShortcutKeys value={value} platform={platform} />
                      </Button>
                      <DropdownMenu.Root onOpenChange={(open) => {
                        if (open)
                          stopRecording()
                      }}
                      >
                        <DropdownMenu.Trigger asChild>
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-xs"
                            disabled={saving}
                            aria-label={`「${action.label}」快捷键操作`}
                            className="text-faint opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 data-[state=open]:opacity-100 [@media(hover:none)]:opacity-100"
                          >
                            <MoreHorizontal />
                          </Button>
                        </DropdownMenu.Trigger>
                        <DropdownMenu.Portal>
                          <DropdownMenu.Content
                            align="end"
                            sideOffset={4}
                            className="z-50 min-w-28 rounded-md border border-panel-border bg-panel p-1 text-sm text-text shadow-pb-float"
                          >
                            <DropdownMenu.Item
                              disabled={value === null}
                              className="flex cursor-pointer items-center gap-2 rounded px-2 py-1.5 outline-none data-disabled:pointer-events-none data-disabled:opacity-40 data-highlighted:bg-hover"
                              onSelect={() => void save({ ...diff, [action.id]: null })}
                            >
                              <X size={14} />
                              清除键位
                            </DropdownMenu.Item>
                            <DropdownMenu.Item
                              disabled={!Object.hasOwn(diff, action.id)}
                              className="flex cursor-pointer items-center gap-2 rounded px-2 py-1.5 outline-none data-disabled:pointer-events-none data-disabled:opacity-40 data-highlighted:bg-hover"
                              onSelect={() => propose(action.id, defaultLatexShortcut(action.id, platform), true)}
                            >
                              <RotateCcw size={14} />
                              恢复默认
                            </DropdownMenu.Item>
                          </DropdownMenu.Content>
                        </DropdownMenu.Portal>
                      </DropdownMenu.Root>
                    </div>
                  </div>
                )}
          </div>
        )
      })}
    </div>
  )

  return (
    <>
      <GroupCaption>LaTeX 快捷键</GroupCaption>
      <div className="mt-3 mb-1 text-sm font-medium text-muted">编辑操作</div>
      {renderGroup('edit')}
      <div className="mt-5 mb-1 text-sm font-medium text-muted">插入操作</div>
      {renderGroup('insert')}
      <ModalPresence>
        {pending
          ? (
              <ConfirmDialog
                title="快捷键已被占用"
                confirmText="重新分配"
                busy={saving}
                onCancel={() => setPending(null)}
                onConfirm={() => apply(pending)}
              >
                <p className="mt-3 text-sm text-muted">
                  {displayLatexKey(pending.key, platform)}
                  {' 已用于 '}
                  {[
                    ...pending.conflicts.actions.map(id => LATEX_SHORTCUT_ACTIONS.find(action => action.id === id)!.label),
                    ...pending.conflicts.native,
                  ].join('、')}
                  。确认后，原动作将失去该键位。
                </p>
              </ConfirmDialog>
            )
          : null}
      </ModalPresence>
    </>
  )
}
