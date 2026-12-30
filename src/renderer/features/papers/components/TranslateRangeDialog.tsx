import { Input } from '@renderer/components/ui/Input'
import ModalShell from '@renderer/components/ui/ModalShell'
import { DialogFooter } from '@renderer/components/widget/DialogFooter'
import { cn } from '@renderer/lib/cn'
import { TranslateRangeDialog as skin } from '@renderer/themes/parts/papers'
import { OVERLAY_Z } from '@renderer/themes/shared/overlayZ'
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
      panelClassName={`w-[28rem] ${skin.ModalShell}`}
    >
      <div id={titleId} className={skin.heading}>
        翻译 PDF
      </div>
      <div className={cn('break-all', skin.secondary)}>{fileName}</div>
      <form
        className={skin.form}
        onSubmit={(event) => {
          event.preventDefault()
          onConfirm(pageRange.trim())
        }}
      >
        <label htmlFor={`${titleId}-range`} className={cn('block', skin.label)}>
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
          className={cn('list-disc', skin.ul)}
        >
          <li>格式：单页或起止页段，如 1-3,5（英文逗号分隔）。</li>
          <li>页码为正整数，从 1 起；区间含首尾，起始页不大于结束页。</li>
          <li>分隔符两侧可留空格；顺序不限，重复、重叠或相邻范围自动合并。</li>
          <li>留空翻译全部；超出 PDF 页数会报错，未选页保留原样。</li>
        </ul>
        <DialogFooter
          className={skin.DialogFooter}
          cancel={{ label: '取消', onClick: onCancel }}
          confirm={{ label: '开始翻译', submit: true }}
        />
      </form>
    </ModalShell>
  )
}
