import type { VariantProps } from 'class-variance-authority'
// shadcn/ui Button（radix 变体，手动复制改造）：变体/尺寸基础钮。
// 改造点：cva 变体由 cn-* 钩子改写为项目令牌具体类；Slot 取 radix-ui 统一包；
// 图标尺寸随 size 档（lucide 默认 24px 需显式约束）。
import type * as React from 'react'
import { cva } from 'class-variance-authority'
import { Slot } from 'radix-ui'
import { cn } from '@/lib/cn'

const buttonVariants = cva(
  'group/button inline-flex shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-md transition-all outline-none select-none focus-visible:ring-2 focus-visible:ring-accent-line focus-visible:ring-inset disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0',
  {
    variants: {
      variant: {
        default: 'border-0 bg-primary text-primary-text hover:brightness-105',
        outline: 'border border-chipborder bg-transparent text-text hover:bg-hover',
        secondary: 'bg-hover text-text hover:bg-active',
        ghost: 'border-0 bg-transparent text-muted hover:bg-hover hover:text-text',
        destructive: 'border-0 bg-danger text-white hover:bg-danger-hover',
        link: 'text-accent hover:underline',
      },
      size: {
        'default': 'h-8 rounded-md px-3 text-base [&_svg]:size-4',
        'sm': 'h-7 rounded-md px-2.5 text-sm [&_svg]:size-3.5',
        'xs': 'h-6 gap-1 rounded px-2 text-xs [&_svg]:size-3',
        'lg': 'h-9 rounded-md px-4 text-md [&_svg]:size-4',
        'icon': 'size-8 rounded [&_svg]:size-4 justify-center',
        'icon-xs': 'size-6 rounded [&_svg]:size-3 justify-center',
        'icon-sm': 'size-7 rounded [&_svg]:size-3.5 justify-center',
        'icon-lg': 'size-9 rounded [&_svg]:size-4 justify-center',
      },
    },
    defaultVariants: {
      variant: 'default',
      size: 'default',
    },
  },
)

function Button({
  className,
  variant = 'default',
  size = 'default',
  asChild = false,
  ...props
}: React.ComponentProps<'button'>
  & VariantProps<typeof buttonVariants> & {
    asChild?: boolean
  }) {
  const Comp = asChild ? Slot.Root : 'button'

  return (
    <Comp
      data-slot="button"
      data-variant={variant}
      data-size={size}
      className={cn(buttonVariants({ variant, size, className }))}
      {...props}
    />
  )
}

export { Button, buttonVariants }
