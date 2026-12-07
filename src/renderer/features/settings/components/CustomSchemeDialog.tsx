/**
 * @description 自定义配色弹窗：名称 + 中性/强调纯色块色板 + 明暗预览；编辑态可删除。
 */

import type { CustomThemeScheme, RadixAccentId, RadixNeutralId, ThemeSchemeCore } from '@shared/lib/themeSchemes'
import { Button } from '@renderer/components/ui/Button'
import { Input } from '@renderer/components/ui/Input'
import ModalShell, { ModalPresence } from '@renderer/components/ui/ModalShell'
import ConfirmDialog from '@renderer/components/widget/ConfirmDialog'
import { DialogFooter } from '@renderer/components/widget/DialogFooter'
import { cn } from '@renderer/lib/cn'
import { OVERLAY_Z } from '@renderer/styles/overlayZ'
import {

  RADIX_ACCENT_IDS,
  RADIX_NEUTRAL_IDS,

  radixPrimaryText,
  radixSchemeCore,

} from '@shared/lib/themeSchemes'
import { useId, useState } from 'react'

const cap = (id: string): string => id.charAt(0).toUpperCase() + id.slice(1)

function PreviewRow({
  label,
  colors,
  primaryText,
}: {
  label: string
  colors: ThemeSchemeCore
  primaryText: string
}) {
  return (
    <div className="flex items-center gap-2.5">
      <span className="w-7 flex-none text-xs text-faint">{label}</span>
      <span className="flex flex-none items-center gap-1">
        {(['bg', 'panel', 'text', 'accent'] as const).map(key => (
          <span
            key={key}
            className="size-4 rounded border border-chipborder"
            style={{ backgroundColor: colors[key] }}
          />
        ))}
      </span>
      <span
        className="flex-none rounded px-2 py-0.5 text-xs font-medium"
        style={{ backgroundColor: colors.accent, color: primaryText }}
      >
        Aa
      </span>
    </div>
  )
}

export default function CustomSchemeDialog({
  initial,
  defaultName,
  onCancel,
  onSave,
  onDelete,
}: {
  /** 编辑目标；null 表示新建 */
  initial: CustomThemeScheme | null
  /** 新建时的默认名称 */
  defaultName: string
  /** 取消 */
  onCancel: () => void
  /** 保存（id 为空表示新建） */
  onSave: (draft: {
    id?: string
    name: string
    neutral: RadixNeutralId
    accent: RadixAccentId
  }) => void
  /** 删除（仅编辑态） */
  onDelete: (id: string) => void
}) {
  const titleId = useId()
  const [name, setName] = useState(initial?.name ?? defaultName)
  const [neutral, setNeutral] = useState<RadixNeutralId>(initial?.neutral ?? 'gray')
  const [accent, setAccent] = useState<RadixAccentId>(initial?.accent ?? 'blue')
  const [hover, setHover] = useState<{ neutral: RadixNeutralId, accent: RadixAccentId } | null>(
    null,
  )
  const [confirmingDelete, setConfirmingDelete] = useState(false)
  const preview = hover ?? { neutral, accent }
  const previewLight = radixSchemeCore(preview.neutral, preview.accent, 'light')
  const previewDark = radixSchemeCore(preview.neutral, preview.accent, 'dark')
  const previewPrimaryText = radixPrimaryText(preview.accent)

  return (
    <>
      <ModalShell
        z={OVERLAY_Z.modal}
        onDismiss={onCancel}
        dismissOnBackdrop={!confirmingDelete}
        escClose={!confirmingDelete}
        ariaLabelledBy={titleId}
        panelClassName="w-[35rem] max-w-full p-5"
      >
        <div id={titleId} className="text-md font-semibold text-text">
          {initial ? '编辑自定义配色' : '新建自定义配色'}
        </div>
        <label className="mt-4 flex flex-col gap-1.5">
          <span className="text-xs text-muted">名称</span>
          <Input
            value={name}
            maxLength={40}
            aria-label="配色方案名称"
            onChange={event => setName(event.target.value)}
          />
        </label>

        <div className="mt-4 text-xs text-muted">中性色</div>
        <div className="mt-2 grid grid-cols-6 gap-2.5">
          {RADIX_NEUTRAL_IDS.map((id) => {
            const active = neutral === id
            const color = radixSchemeCore(id, accent, 'light').bg
            return (
              <Button
                key={id}
                type="button"
                variant="ghost"
                aria-pressed={active}
                aria-label={cap(id)}
                title={cap(id)}
                className="flex h-auto w-full min-w-0 flex-col items-stretch gap-1.5 p-0 text-left font-normal hover:bg-transparent"
                onMouseEnter={() => setHover({ neutral: id, accent })}
                onMouseLeave={() => setHover(null)}
                onFocus={() => setHover({ neutral: id, accent })}
                onBlur={() => setHover(null)}
                onClick={() => {
                  setNeutral(id)
                  setHover(null)
                }}
              >
                <span
                  className={cn(
                    'h-8.5 rounded-md border',
                    active ? 'border-accent ring-2 ring-accent' : 'border-chipborder',
                  )}
                  style={{ backgroundColor: color }}
                />
                <span
                  className={cn(
                    'truncate text-center text-2xs',
                    active ? 'font-semibold text-text' : 'text-muted',
                  )}
                >
                  {cap(id)}
                </span>
              </Button>
            )
          })}
        </div>

        <div className="mt-4 text-xs text-muted">强调色</div>
        <div className="mt-2 grid grid-cols-7 gap-x-2 gap-y-2.5">
          {RADIX_ACCENT_IDS.map((id) => {
            const active = accent === id
            const color = radixSchemeCore(neutral, id, 'light').accent
            return (
              <Button
                key={id}
                type="button"
                variant="ghost"
                aria-pressed={active}
                aria-label={cap(id)}
                title={cap(id)}
                className="flex h-auto w-full min-w-0 flex-col items-stretch gap-1.5 p-0 text-left font-normal hover:bg-transparent"
                onMouseEnter={() => setHover({ neutral, accent: id })}
                onMouseLeave={() => setHover(null)}
                onFocus={() => setHover({ neutral, accent: id })}
                onBlur={() => setHover(null)}
                onClick={() => {
                  setAccent(id)
                  setHover(null)
                }}
              >
                <span
                  className={cn(
                    'h-8.5 rounded-md border',
                    active ? 'border-accent ring-2 ring-accent' : 'border-chipborder',
                  )}
                  style={{ backgroundColor: color }}
                />
                <span
                  className={cn(
                    'truncate text-center text-2xs',
                    active ? 'font-semibold text-text' : 'text-muted',
                  )}
                >
                  {cap(id)}
                </span>
              </Button>
            )
          })}
        </div>

        <div className="mt-4 rounded-md border border-panel-border bg-panel-soft p-3">
          <div className="mb-2 flex items-center gap-2">
            <span className="text-xs text-muted">预览</span>
            <span className="ml-auto text-xs font-semibold text-text">
              {cap(preview.neutral)}
              {' '}
              ·
              {cap(preview.accent)}
            </span>
          </div>
          <div className="flex flex-col gap-2">
            <PreviewRow
              label="浅色"
              colors={previewLight}
              primaryText={previewPrimaryText}
            />
            <PreviewRow
              label="深色"
              colors={previewDark}
              primaryText={previewPrimaryText}
            />
          </div>
        </div>

        <DialogFooter
          className="mt-4"
          cancel={{ onClick: onCancel }}
          confirm={{
            label: '保存',
            onClick: () =>
              onSave({
                id: initial?.id,
                name: name.trim() || defaultName,
                neutral,
                accent,
              }),
          }}
        >
          {initial
            ? (
                <Button
                  type="button"
                  variant="destructive"
                  size="sm"
                  className="mr-auto"
                  onClick={() => setConfirmingDelete(true)}
                >
                  删除
                </Button>
              )
            : null}
        </DialogFooter>
      </ModalShell>
      <ModalPresence>
        {initial && confirmingDelete
          ? (
              <ConfirmDialog
                title="删除自定义配色？"
                onCancel={() => setConfirmingDelete(false)}
                onConfirm={() => {
                  setConfirmingDelete(false)
                  onDelete(initial.id)
                }}
              >
                删除后无法恢复；若正在使用，会回到默认方案。
              </ConfirmDialog>
            )
          : null}
      </ModalPresence>
    </>
  )
}
