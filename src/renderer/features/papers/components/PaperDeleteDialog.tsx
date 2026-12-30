/**
 * @description 论文删除确认文案按待删篇数显示单篇或批量说明。
 */

import ConfirmDialog from '@renderer/components/widget/ConfirmDialog'
import { PaperDeleteDialog as skin } from '@renderer/themes/parts/papers'

interface PaperDeleteDialogProps {
  /** 待删论文篇数（决定标题与正文的单复数文案） */
  count: number
  /** 确认删除执行中：确认钮禁用防重复提交 */
  busy?: boolean
  /** 确认删除 */
  onConfirm: () => void
  /** 取消（仅按钮关闭） */
  onCancel: () => void
}

/**
 * @description 论文删除确认对话框：按篇数给出单复数文案，提醒删除连带附件与标注且不可撤销。
 * @remarks 硬删语义（主进程删行并递归删附件夹），文案与行为必须同步保持「不可撤销」警示。
 */
export function PaperDeleteDialog({ count, busy, onConfirm, onCancel }: PaperDeleteDialogProps) {
  return (
    <ConfirmDialog
      title={count === 1
        ? '删除这篇论文？'
        : `删除 ${count} 篇论文？`}
      busy={busy}
      onConfirm={onConfirm}
      onCancel={onCancel}
    >
      <div className={skin.secondary}>
        {count === 1
          ? '将一并删除其附件与标注，操作不可撤销。'
          : '将一并删除这些论文的附件与标注，操作不可撤销。'}
      </div>
    </ConfirmDialog>
  )
}
