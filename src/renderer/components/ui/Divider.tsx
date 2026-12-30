/**
 * @description 分隔线：菜单/工具条/面板内的 hairline 分组界（横 10 竖 17 处手写串的单点收敛）。
 */

import { cn } from '@renderer/lib/cn'
import { Divider as skin } from '@renderer/themes/parts/components'

/**
 * @description hairline 分隔线。
 */
export default function Divider({
  orientation = 'horizontal',
  className,
}: {
  orientation?: 'horizontal' | 'vertical'
  className?: string
}) {
  return (
    <div
      aria-hidden="true"
      className={cn(
        'flex-none',
        skin.divBgHairline,
        orientation === 'horizontal'
          ? 'h-px w-full'
          : 'w-px self-stretch',
        className,
      )}
    />
  )
}
