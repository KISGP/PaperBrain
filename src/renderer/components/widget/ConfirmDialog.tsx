import type { ReactNode } from 'react'
import Checkbox from '@renderer/components/ui/Checkbox'
import ModalShell from '@renderer/components/ui/ModalShell'
import { DialogFooter } from '@renderer/components/widget/DialogFooter'
import { OVERLAY_Z } from '@renderer/styles/overlayZ'
import { useId } from 'react'

interface ConfirmDialogProps {
  /** 标题 */
  title: string
  /** 正文：渲染在标题之下按钮行之上，行间距由内容自带 */
  children: ReactNode
  /** 遮罩层级（默认 OVERLAY_Z.confirm） */
  z?: number
  /** 确认执行中：确认钮禁用防重复提交 */
  busy?: boolean
  /** 「下次不再询问」槽：提供即显示该行 */
  dontAsk?: { value: boolean, label?: string, onChange: (v: boolean) => void }
  /** 确认钮文案（默认「删除」） */
  confirmText?: string
  /** 取消钮文案（默认「取消」） */
  cancelText?: string
  /** 确认 */
  onConfirm: () => void
  /** 取消（仅按钮关闭） */
  onCancel: () => void
}

/**
 * @description 确认对话框：26.25rem 窄面板，危险确认钮；不提供遮罩 / Esc 关闭，保持强确认语义。
 */
export default function ConfirmDialog({
  title,
  children,
  z,
  busy,
  dontAsk,
  confirmText,
  cancelText,
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  const titleId = useId()
  return (
    <ModalShell z={z ?? OVERLAY_Z.confirm} ariaLabelledBy={titleId} panelClassName="w-[26.25rem] p-5">
      <div id={titleId} className="text-md font-semibold text-text">
        {title}
      </div>
      {children}
      {dontAsk
        ? (
            <label className="mt-4 flex cursor-pointer items-center gap-2 text-sm text-text select-none">
              <Checkbox checked={dontAsk.value} onChange={dontAsk.onChange} />
              {dontAsk.label ?? '下次不再询问'}
            </label>
          )
        : null}
      <DialogFooter
        className="mt-4"
        cancel={{ label: cancelText ?? '取消', onClick: onCancel }}
        confirm={{
          label: confirmText ?? '删除',
          onClick: onConfirm,
          disabled: busy,
          destructive: true,
        }}
      />
    </ModalShell>
  )
}
