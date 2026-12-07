/**
 * @description 从 Google Fonts 按家族名添加字体的对话框：精确输入 + css2 验证（宿主实现校验落库），
 * 行内反馈验证中/不存在/网络失败/重复。
 */

import { Input } from '@renderer/components/ui/Input'
import ModalShell from '@renderer/components/ui/ModalShell'
import { DialogFooter } from '@renderer/components/widget/DialogFooter'
import { OVERLAY_Z } from '@renderer/styles/overlayZ'
import { useId, useState } from 'react'

export type GoogleFontAddResult = 'ok' | 'missing' | 'network' | 'duplicate'

function GoogleFontDialog({
  onAdd,
  onClose,
}: {
  /** 校验并落库（含去重），返回结果驱动行内反馈；ok 时本组件自行收起 */
  onAdd: (family: string) => Promise<GoogleFontAddResult>
  /** 关闭回调 */
  onClose: () => void
}) {
  const titleId = useId()
  const [name, setName] = useState('')
  const [pending, setPending] = useState(false)
  const [message, setMessage] = useState('')

  const submit = async () => {
    const family = name.trim()
    if (!family || pending)
      return
    setPending(true)
    setMessage('')
    const result = await onAdd(family)
    setPending(false)
    if (result === 'ok') {
      onClose()
      return
    }
    setMessage(result === 'duplicate'
      ? '该字体已在列表中'
      : result === 'missing'
        ? 'Google Fonts 上没有这个家族，请检查名称'
        : '网络不可用，请稍后重试')
  }

  return (
    <ModalShell
      z={OVERLAY_Z.modal}
      onDismiss={onClose}
      escClose={!pending}
      dismissOnBackdrop={!pending}
      ariaLabelledBy={titleId}
      panelClassName="w-[24rem] max-w-full p-5"
    >
      <div id={titleId} className="text-md font-semibold text-text">从 Google Fonts 添加字体</div>
      <label className="mt-4 flex flex-col gap-1.5">
        <span className="text-xs text-muted">字体家族名（如 Noto Sans SC）</span>
        <Input
          value={name}
          maxLength={80}
          autoFocus
          aria-label="Google Fonts 家族名"
          onChange={event => setName(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter')
              void submit()
          }}
        />
      </label>
      {message
        ? <div className="mt-2 text-xs text-danger-text">{message}</div>
        : null}
      <DialogFooter
        className="mt-4"
        cancel={{ onClick: onClose, disabled: pending }}
        confirm={{
          label: pending ? '验证中' : '添加',
          onClick: () => void submit(),
          disabled: pending || !name.trim(),
        }}
      />
    </ModalShell>
  )
}

export default GoogleFontDialog
