/**
 * @description 基础按钮：变体只表达语义——default 主操作实底 / ghost 次级与图标钮 / destructive 危险确认。
 * 形状差异（圆形、胶囊、整行、全宽）由调用方 className 覆盖，不新增变体；Slot 取 radix-ui 统一包。
 * 图标尺寸随 size 档（lucide 默认 24px 需显式约束），子元素自设的 size 会被档位类覆盖。
 */

import type { VariantProps } from 'class-variance-authority'
import type * as React from 'react'
import { cn } from '@renderer/lib/cn'
import { cva } from 'class-variance-authority'
import { Slot } from 'radix-ui'

const buttonVariants = cva(
  'group/button inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-md whitespace-nowrap transition-all outline-none select-none focus-visible:ring-2 focus-visible:ring-accent-line focus-visible:ring-inset disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0',
  {
    variants: {
      variant: {
        default: 'border-0 bg-primary text-primary-text hover:brightness-105',
        ghost: 'border-0 bg-transparent text-muted hover:bg-hover hover:text-text',
        destructive: 'border-0 bg-danger text-white hover:bg-danger-hover',
      },
      size: {
        'default': 'h-8 rounded-md px-3 text-base [&_svg]:size-4',
        'sm': 'h-7 rounded-md px-2.5 text-sm [&_svg]:size-3.5',
        'xs': 'h-6 gap-1 rounded px-2 text-xs [&_svg]:size-3',
        'lg': 'h-9 rounded-md px-4 text-md [&_svg]:size-4',
        'icon': 'size-8 justify-center rounded [&_svg]:size-4',
        'icon-sm': 'size-7 justify-center rounded [&_svg]:size-3.5',
        'icon-xs': 'size-6 justify-center rounded [&_svg]:size-3',
        'icon-2xs': 'size-4 justify-center rounded [&_svg]:size-3',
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
