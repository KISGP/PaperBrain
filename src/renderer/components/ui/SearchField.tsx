import { Input, inputVariants } from '@renderer/components/ui/Input'
import { cn } from '@renderer/lib/cn'
import { SearchField as skin } from '@renderer/themes/parts/components'
import Surface from '@renderer/themes/Surface'
import { Search } from 'lucide-react'
import { type ComponentProps, type ReactNode } from 'react'

interface SearchFieldProps extends Omit<ComponentProps<typeof Input>, 'size' | 'className' | 'children'> {
  // field=面板与浮层内检索；lg=录入页；hero=检索页主搜索条（大药丸）
  size?: 'field' | 'lg' | 'hero'
  // 前导图标（缺省放大镜）
  icon?: ReactNode
  // 输入框之后的行内控件（筛选钮、提交钮）
  children?: ReactNode
  // 外壳附加类（宽度、错误描边）
  className?: string
}

function SearchField({
  size = 'field',
  icon,
  children,
  className,
  ...props
}: SearchFieldProps) {
  const hero = size === 'hero'
  return (
    <div
      data-slot="search-field"
      className={cn(
        inputVariants({
          size: hero
            ? 'lg'
            : size,
        }),
        'flex items-center',
        hero
          ? ['search-hero h-13.5', skin.action]
          : skin.container,
        className,
      )}
    >
      {hero && <Surface variant="field" />}
      {icon ?? (
        <Search
          aria-hidden="true"
          size={hero ? 19 : 16}
          className={cn('flex-none', hero ? skin.Search : skin.Search2)}
        />
      )}
      <Input
        {...props}
        size="bare"
        className={cn(
          'h-full min-w-0 flex-1',
          skin.Input,
          hero && skin.Input2,
        )}
      />
      {children}
    </div>
  )
}

export { SearchField }
