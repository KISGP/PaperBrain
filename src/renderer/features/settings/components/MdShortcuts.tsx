import type { MdShortcutAction, MdShortcutDiff } from '@/lib/mdShortcuts'
import { useQueryClient } from '@tanstack/react-query'
// 录制经 window 捕获级 keydown 完成（Esc 取消、Backspace/Delete 清除绑定，其余键须含 Ctrl 或 Alt）；
// 保存走 settings.mdShortcuts diff；冲突按「覆盖并提示」——被覆盖动作回退无键并黄字提示（会话内提示）。
import { useCallback, useEffect, useState } from 'react'
import { useApp } from '@/app/hooks/useApp'
import { Button } from '@/components/ui/Button'
import SectionCard from '@/components/ui/SectionCard'
import { cn } from '@/lib/cn'
import {
  effectiveMdBinding,
  isRecordableKey,
  MD_SHORTCUT_ACTIONS,
  mdKeyDisplay,

  normalizeMdShortcutDiff,
  recordedKeyFromEvent,
  resolveAssignments,
} from '@/lib/mdShortcuts'
// 设置页「Markdown 快捷键」卡片：md 编辑器键位录制 / 清除绑定 / 恢复默认。
import { saveSetting } from '@/lib/settings'
import { GroupCaption, SettingRow } from '../ui'

/**
 * @description 键位行：动作名 + 录制按钮（+ 非默认时的恢复默认按钮）；录制与覆盖提示占说明行。
 */
function MdShortcutRow({
  action,
  diff,
  recording,
  hint,
  overriddenBy,
  onRecord,
  onRestore,
}: {
  action: MdShortcutAction
  diff: MdShortcutDiff
  recording: boolean
  hint: string | null
  overriddenBy: string | null
  onRecord: () => void
  onRestore: () => void
}) {
  const value = effectiveMdBinding(diff, action)
  const modified = action.id in diff
  const note = overriddenBy
    ? (
        <span className="text-want-text">
          键位已让给「
          {overriddenBy}
          」
        </span>
      )
    : recording
      ? (
          hint
            ? (
                <span className="text-want-text">{hint}</span>
              )
            : (
                '按下新组合；Esc 取消，Backspace/Delete 清除绑定。'
              )
        )
      : null

  return (
    <SettingRow
      label={(
        <>
          {action.label}
          {action.docOnly
            ? (
                <span className="ml-1.5 text-sm text-faint">仅整页笔记</span>
              )
            : null}
        </>
      )}
      note={note ?? undefined}
      control={(
        <>
          <span className="flex w-16 flex-none justify-end">
            {modified
              ? (
                  <Button
                    variant="ghost"
                    type="button"
                    aria-label={`恢复「${action.label}」默认快捷键`}
                    onClick={onRestore}
                    className="h-8 flex-none cursor-pointer rounded-md border-0 bg-transparent px-1.5 text-sm text-muted transition-colors hover:bg-hover hover:text-text"
                  >
                    恢复默认
                  </Button>
                )
              : null}
          </span>
          <Button
            variant="ghost"
            type="button"
            aria-label={`录制「${action.label}」快捷键，当前 ${mdKeyDisplay(value)}`}
            onClick={onRecord}
            className={cn(
              'h-8 w-[8.25rem] flex-none cursor-pointer rounded-md border px-2.5 text-base tabular-nums transition-colors ',
              recording
                ? 'border-accent bg-hover text-accent'
                : value === null
                  ? 'border-chipborder bg-panel text-faint hover:bg-hover'
                  : modified
                    ? 'border-chipborder bg-panel text-accent hover:bg-hover'
                    : 'border-chipborder bg-panel text-text hover:bg-hover',
            )}
          >
            {recording
              ? '按下按键…'
              : mdKeyDisplay(value)}
          </Button>
        </>
      )}
    />
  )
}

/**
 * @description 设置页「编辑器」分类：Markdown 快捷键列表。
 */
export default function MdShortcutsCard() {
  const { settings } = useApp()
  const qc = useQueryClient()
  const diff = normalizeMdShortcutDiff(settings.mdShortcuts)
  const [recordingId, setRecordingId] = useState<string | null>(null)
  const [hint, setHint] = useState<string | null>(null)
  // 最近一次保存产生的覆盖（动作 id → 占用方动作名），下一次保存时整体替换
  const [overridden, setOverridden] = useState<Record<string, string> | null>(
    null,
  )

  const saveDiff = useCallback(
    async (next: MdShortcutDiff, overriddenNow?: Record<string, string>) => {
      await saveSetting({ mdShortcuts: next })
      void qc.invalidateQueries({
        queryKey: ['config'],
      })
      setOverridden(
        overriddenNow && Object.keys(overriddenNow).length > 0
          ? overriddenNow
          : null,
      )
    },
    [qc],
  )

  // 录制态捕获级 keydown：Esc 取消；Backspace/Delete 清除绑定；其余键归一为键串后分配
  useEffect(() => {
    if (!recordingId)
      return
    const action = MD_SHORTCUT_ACTIONS.find(a => a.id === recordingId)
    if (!action) {
      setRecordingId(null)
      return
    }
    const finish = () => {
      setRecordingId(null)
      setHint(null)
    }
    const onKeyDown = (e: KeyboardEvent) => {
      e.preventDefault()
      e.stopPropagation()
      if (e.key === 'Escape') {
        finish()
        return
      }
      if (e.key === 'Backspace' || e.key === 'Delete') {
        void saveDiff({ ...diff, [action.id]: null })
        finish()
        return
      }
      const key = recordedKeyFromEvent(e)
      if (key === null)
        return
      if (!isRecordableKey(key)) {
        setHint('快捷键需包含 Ctrl 或 Alt')
        return
      }
      const { next, overridden: now } = resolveAssignments(
        diff,
        action.id,
        key,
      )
      void saveDiff(next, now)
      finish()
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [recordingId, diff, saveDiff])

  return (
    <>
      <GroupCaption>快捷键</GroupCaption>

      <SectionCard>
        {MD_SHORTCUT_ACTIONS.map(action => (
          <MdShortcutRow
            key={action.id}
            action={action}
            diff={diff}
            recording={recordingId === action.id}
            hint={hint}
            overriddenBy={overridden?.[action.id] ?? null}
            onRecord={() => {
              setHint(null)
              setOverridden(null)
              setRecordingId(cur => (cur === action.id
                ? null
                : action.id))
            }}
            onRestore={() => {
              const next = { ...diff }
              delete next[action.id]
              void saveDiff(next)
            }}
          />
        ))}
      </SectionCard>
    </>
  )
}
