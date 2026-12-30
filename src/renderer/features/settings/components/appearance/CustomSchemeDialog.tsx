/**
 * @description 自定义配色弹窗：名称 + 中性/强调纯色块色板 + 明暗预览；编辑态可删除。
 */

import { Button } from '@renderer/components/ui/Button'
import { Input } from '@renderer/components/ui/Input'
import ModalShell, { ModalPresence } from '@renderer/components/ui/ModalShell'
import ConfirmDialog from '@renderer/components/widget/ConfirmDialog'
import { DialogFooter } from '@renderer/components/widget/DialogFooter'
import { cn } from '@renderer/lib/cn'
import { CustomSchemeDialog as skin } from '@renderer/themes/parts/settings'
import { OVERLAY_Z } from '@renderer/themes/shared/overlayZ'
import { type CustomThemeScheme, RADIX_ACCENT_IDS, RADIX_NEUTRAL_IDS, type RadixAccentId, type RadixNeutralId, radixPrimaryText, radixSchemeCore, type ThemeSchemeCore } from '@shared/lib/themeSchemes'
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
    <div className={cn('flex items-center', skin.container)}>
      <span className={cn('w-7 flex-none', skin.hint)}>{label}</span>
      <span className={cn('flex flex-none items-center', skin.label)}>
        {(['bg', 'panel', 'text', 'accent'] as const).map(key => (
          <span
            key={key}
            className={skin.spanBorderChipborder}
            style={{ backgroundColor: colors[key] }}
          />
        ))}
      </span>
      <span
        className={cn('flex-none', skin.label2)}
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
        panelClassName={`w-[35rem] max-w-full ${skin.ModalShell}`}
      >
        <div id={titleId} className={skin.heading}>
          {initial ? '编辑自定义配色' : '新建自定义配色'}
        </div>
        <label className={cn('flex flex-col', skin.label3)}>
          <span className={skin.secondary}>名称</span>
          <Input
            value={name}
            maxLength={40}
            aria-label="配色方案名称"
            onChange={event => setName(event.target.value)}
          />
        </label>

        <div className={skin.secondary2}>中性色</div>
        <div className={cn('grid grid-cols-6', skin.container2)}>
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
                className={cn('flex h-auto w-full min-w-0 flex-col items-stretch text-left', skin.ButtonFontNormal)}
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
                    'h-8.5',
                    skin.label4,
                    active ? skin.spanBorderAccent : skin.spanBorderChipborder2,
                  )}
                  style={{ backgroundColor: color }}
                />
                <span
                  className={cn(
                    'text-center',
                    skin.label5,
                    active ? skin.heading2 : skin.secondary3,
                  )}
                >
                  {cap(id)}
                </span>
              </Button>
            )
          })}
        </div>

        <div className={skin.secondary2}>强调色</div>
        <div className={cn('grid grid-cols-7', skin.container3)}>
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
                className={cn('flex h-auto w-full min-w-0 flex-col items-stretch text-left', skin.ButtonFontNormal)}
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
                    'h-8.5',
                    skin.label4,
                    active ? skin.spanBorderAccent : skin.spanBorderChipborder2,
                  )}
                  style={{ backgroundColor: color }}
                />
                <span
                  className={cn(
                    'text-center',
                    skin.label5,
                    active ? skin.heading2 : skin.secondary3,
                  )}
                >
                  {cap(id)}
                </span>
              </Button>
            )
          })}
        </div>

        <div className={skin.container4}>
          <div className={cn('flex items-center', skin.container5)}>
            <span className={skin.secondary}>预览</span>
            <span className={skin.heading3}>
              {cap(preview.neutral)}
              {' '}
              ·
              {cap(preview.accent)}
            </span>
          </div>
          <div className={cn('flex flex-col', skin.container6)}>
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
          className={skin.DialogFooter}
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
                  className={skin.action}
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
