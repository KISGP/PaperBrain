/**
 * @description 附件删除确认对话框：图表/标注连带统计与「下次不再询问」槽，壳体走公共 ConfirmDialog。
 */

import ConfirmDialog from '@renderer/components/widget/ConfirmDialog'
import { cn } from '@renderer/lib/cn'
import { DeleteConfirmDialog as skin } from '@renderer/themes/parts/papers'
import { OVERLAY_Z } from '@renderer/themes/shared/overlayZ'

export interface DeletePrompt {
  id: string
  name: string
  /** null = 统计不可得（按可能有关联数据处理，弹无计数文案） */
  annotations: number | null
  figures: number | null
}

export default function DeleteConfirmDialog({
  prompt,
  dontAsk,
  onDontAsk,
  onCancel,
  onConfirm,
}: {
  prompt: DeletePrompt
  dontAsk: boolean
  onDontAsk: (v: boolean) => void
  onCancel: () => void
  onConfirm: () => void
}) {
  return (
    <ConfirmDialog
      title="删除附件？"
      z={OVERLAY_Z.modal}
      dontAsk={{ value: dontAsk, onChange: onDontAsk }}
      onConfirm={onConfirm}
      onCancel={onCancel}
    >
      <div className={cn('break-all', skin.container)}>{prompt.name}</div>
      <div className={skin.secondary}>
        {prompt.annotations == null || prompt.figures == null
          ? '关联标注/图表统计失败，删除附件将一并删除这些数据'
          : `该附件有 ${[
            prompt.figures > 0
              ? `${prompt.figures} 张图表`
              : '',
            prompt.annotations > 0
              ? `${prompt.annotations} 条标注`
              : '',
          ]
            .filter(Boolean)
            .join('、')}，删除附件将一并删除这些数据。`}
      </div>
    </ConfirmDialog>
  )
}
