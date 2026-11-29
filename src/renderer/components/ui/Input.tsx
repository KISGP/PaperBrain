// shadcn/ui Input（radix 变体，手动复制改造）：基础输入框。
// 改造点：shadcn 令牌类→项目令牌（项目输入一致形态：面板软底+细边框+聚焦换 accent 边）。
import type * as React from 'react'
import { cn } from '@/lib/cn'

function Input({ className, type, ...props }: React.ComponentProps<'input'>) {
  return (
    <input
      type={type}
      data-slot="input"
      className={cn(
        'h-7 w-full min-w-0 rounded-md border border-panel-border bg-panel-soft px-2 text-sm text-text transition-colors outline-none placeholder:text-faint focus:border-accent disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50',
        className,
      )}
      {...props}
    />
  )
}

export { Input }
