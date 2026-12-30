/**
 * @description rail 区块空态：虚线描边占位卡，居中弱化图标，纵向撑满所在区块。
 */

import { cn } from '@renderer/lib/cn'
import { RailEmptyCard as skin } from '@renderer/themes/parts/app'
import { type LucideIcon } from 'lucide-react'

interface RailEmptyCardProps {
  /** 占位卡内的弱化图标，按区块语义传入（分组 Folder / 标签 Tag）。 */
  icon: LucideIcon
  /** 占位卡的可访问名称（读屏用，视觉不显示文字）。 */
  label: string
}

/**
 * @description rail 分组 / 标签区块无数据时的占位卡：虚线空卡 + 居中弱化图标，纵向撑满区块高度。
 */
export default function RailEmptyCard({ icon: Icon, label }: RailEmptyCardProps) {
  return (
    <div
      role="img"
      aria-label={label}
      className={cn('flex min-h-0 flex-1 items-center justify-center', skin.container)}
    >
      <Icon size={18} strokeWidth={1.6} className={skin.Icon} />
    </div>
  )
}
