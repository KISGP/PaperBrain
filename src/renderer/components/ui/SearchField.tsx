import { Input, inputVariants } from '@renderer/components/ui/Input'
import { cn } from '@renderer/lib/cn'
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
          ? 'h-13.5 gap-2 rounded-full pr-2 pl-3 shadow-sm transition focus-within:border-accent-line hover:border-panel-border'
          : 'gap-2 focus-within:border-accent',
        className,
      )}
    >
      {icon ?? (
        <Search
          aria-hidden="true"
          size={hero ? 19 : 16}
          className={cn('flex-none', hero ? 'text-muted' : 'text-faint')}
        />
      )}
      <Input
        {...props}
        size="bare"
        className={cn(
          'h-full min-w-0 flex-1 p-0',
          hero && 'font-pb text-lg',
        )}
      />
      {children}
    </div>
  )
}

export { SearchField }
