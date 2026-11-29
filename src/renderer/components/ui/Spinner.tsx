// shadcn/ui Spinner（radix 变体，手动复制改造）：加载指示。
// 改造点：IconPlaceholder → lucide Loader 直引。
import { Loader } from 'lucide-react'
import { cn } from '@/lib/cn'

function Spinner({ className, ...props }: React.ComponentProps<'svg'>) {
  return (
    <Loader
      data-slot="spinner"
      role="status"
      aria-label="Loading"
      className={cn('size-4 animate-spin', className)}
      {...props}
    />
  )
}

export { Spinner }
