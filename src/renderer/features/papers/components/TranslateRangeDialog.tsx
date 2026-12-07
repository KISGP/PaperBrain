import { Input } from '@renderer/components/ui/Input'
import ModalShell from '@renderer/components/ui/ModalShell'
import { DialogFooter } from '@renderer/components/widget/DialogFooter'
import { OVERLAY_Z } from '@renderer/styles/overlayZ'
import { useId, useState } from 'react'

/**
 * @description PDF 翻译启动对话框，接收单页与闭区间组成的页码范围。
 */
export default function TranslateRangeDialog({
  fileName,
  onConfirm,
  onCancel,
}: {
  fileName: string
  onConfirm: (pageRange: string) => void
  onCancel: () => void
}) {
  const titleId = useId()
  const [pageRange, setPageRange] = useState('')

  return (
    <ModalShell
      z={OVERLAY_Z.confirm}
      onDismiss={onCancel}
      dismissOnBackdrop
      escClose
      ariaLabelledBy={titleId}
      panelClassName="w-[28rem] p-5"
    >
      <div id={titleId} className="text-md font-semibold text-text">
        翻译 PDF
      </div>
      <div className="mt-2 text-sm break-all text-muted">{fileName}</div>
      <form
        className="mt-4"
        onSubmit={(event) => {
          event.preventDefault()
          onConfirm(pageRange.trim())
        }}
      >
        <label htmlFor={`${titleId}-range`} className="mb-1 block text-sm text-text">
          页码范围
        </label>
        <Input
          id={`${titleId}-range`}
          autoFocus
          value={pageRange}
          onChange={event => setPageRange(event.currentTarget.value)}
          placeholder="1-3,5"
          spellCheck={false}
          aria-label="页码范围"
          aria-describedby={`${titleId}-range-help`}
        />
        <ul
          id={`${titleId}-range-help`}
          className="mt-2 list-disc space-y-0.5 pl-4 text-xs leading-relaxed text-faint"
        >
          <li>格式：单页或起止页段，如 1-3,5（英文逗号分隔）。</li>
          <li>页码为正整数，从 1 起；区间含首尾，起始页不大于结束页。</li>
          <li>分隔符两侧可留空格；顺序不限，重复、重叠或相邻范围自动合并。</li>
          <li>留空翻译全部；超出 PDF 页数会报错，未选页保留原样。</li>
        </ul>
        <DialogFooter
          className="mt-4"
          cancel={{ label: '取消', onClick: onCancel }}
          confirm={{ label: '开始翻译', submit: true }}
        />
      </form>
    </ModalShell>
  )
}
