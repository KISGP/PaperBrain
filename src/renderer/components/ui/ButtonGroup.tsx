import { cn } from '@renderer/lib/cn'
import { useThemeLayout } from '@renderer/themes/layout'
import { type ComponentProps } from 'react'

type ButtonGroupProps = ComponentProps<'div'> & {
  /** 按钮组的无障碍名称。 */
  'aria-label': string
  /** 控制组高、图标按钮边长和内边距。 */
  'size'?: 'sm' | 'md' | 'lg'
  /** 纵向排列时以组宽控制端部半径。 */
  'vertical'?: boolean
  /** 独立绘制背景，避免滤镜改变浮层的定位参照。 */
  'backdrop'?: boolean | 'reading'
}

export function ToolbarBackdrop({ reading = false }: { reading?: boolean }) {
  const render = useThemeLayout().toolbarBackdrop
  return render?.(reading ? 'reading' : 'toolbar') ?? null
}

export default function ButtonGroup({ size = 'md', vertical, backdrop, className, children, ...props }: ButtonGroupProps) {
  return (
    <div {...props} role="group" data-group-size={size} data-vertical={vertical || undefined} className={cn('button-group', className)}>
      {backdrop && <ToolbarBackdrop reading={backdrop === 'reading'} />}
      {children}
    </div>
  )
}
