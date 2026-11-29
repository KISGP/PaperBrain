// 分隔线：菜单/工具条/面板内的 hairline 分组界（横 10 竖 17 处手写串的单点收敛）。
import { cn } from '@/lib/cn'

/**
 * @description hairline 分隔线。
 * @param orientation 横向（h-px 占满宽）或纵向（w-px 占满高，自身须在 flex 行内）。
 * @param className 附加间距/尺寸（如 mx-2 h-5——纵向高度由容器或此类约束）。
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
        'flex-none bg-hairline',
        orientation === 'horizontal'
          ? 'h-px w-full'
          : 'w-px self-stretch',
        className,
      )}
    />
  )
}
