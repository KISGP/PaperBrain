import type * as React from 'react'
import { Button } from '@renderer/components/ui/Button'
import { cn } from '@renderer/lib/cn'
import { Chip as skin } from '@renderer/themes/parts/components'

const CHIP_SIZE
  = {
    default: `h-auto ${skin.default}`,
    xs: `h-auto ${skin.xs}`,
  } as const

interface ChipProps extends Omit<React.ComponentProps<typeof Button>, 'variant' | 'size'> {
  // 选中态：accent 描边 + 选中底
  selected?: boolean
  // 弱化态：整体降不透明度（批量模式下未入选的其余项）
  dimmed?: boolean
  // default=胶囊墙与新建项；xs=对话框内的候选联想项
  size?: keyof typeof CHIP_SIZE
}

function Chip({
  selected = false,
  dimmed = false,
  size = 'default',
  className,
  ...props
}: ChipProps) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      aria-pressed={selected}
      className={cn(
        'max-w-full',
        skin.action,
        CHIP_SIZE[size],
        selected
          ? skin.ButtonBorderAccentLine
          : skin.ButtonBorderChipborder,
        dimmed && skin.action2,
        className,
      )}
      {...props}
    />
  )
}

export { Chip }
