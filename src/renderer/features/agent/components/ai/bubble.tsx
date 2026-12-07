/**
 * @description shadcn/ui Bubble（radix 变体，手动复制改造）：消息气泡（变体对齐方向 + 反应槽）。
 * 改造点：cva 变体由 cn-* 钩子改写为项目令牌具体类；Slot 取 radix-ui 统一包。
 */

import type { VariantProps } from 'class-variance-authority'
import type * as React from 'react'
import { cn } from '@renderer/lib/cn'
import { cva } from 'class-variance-authority'
import { Slot } from 'radix-ui'

const bubbleVariants = cva(
  'group/bubble relative flex w-fit min-w-0 flex-col rounded-xl px-3.5 py-2 text-base leading-relaxed',
  {
    variants: {
      variant: {
        // 助手侧默认：面板底色卡
        default: 'bg-panel-soft text-text',
        secondary: 'bg-hover text-text',
        // 用户侧：蓝色软底
        muted: 'bg-blue-soft text-text',
        tinted: 'bg-accent/10 text-text',
        outline: 'border border-panel-border text-text',
        ghost: 'text-text',
        destructive: 'bg-danger text-white',
      },
    },
    defaultVariants: {
      variant: 'default',
    },
  },
)

function Bubble({
  variant = 'default',
  align = 'start',
  className,
  ...props
}: React.ComponentProps<'div'> & VariantProps<typeof bubbleVariants> & { align?: 'start' | 'end' }) {
  return (
    <div
      data-slot="bubble"
      data-variant={variant}
      data-align={align}
      className={cn(bubbleVariants({ variant }), align === 'end' && 'ml-auto', className)}
      {...props}
    />
  )
}

function BubbleContent({
  asChild = false,
  className,
  ...props
}: React.ComponentProps<'div'> & {
  asChild?: boolean
}) {
  const Comp = asChild ? Slot.Root : 'div'

  return (
    <Comp
      data-slot="bubble-content"
      className={cn('w-fit max-w-full min-w-0 overflow-hidden wrap-break-word [button]:text-left [button,a]:transition-colors', className)}
      {...props}
    />
  )
}

const bubbleReactionsVariants = cva('absolute z-10 flex w-fit items-center justify-center', {
  variants: {
    side: {
      top: 'bottom-full mb-1',
      bottom: 'top-full mt-1',
    },
    align: {
      start: 'left-0',
      end: 'right-0',
    },
  },
  defaultVariants: {
    side: 'bottom',
    align: 'end',
  },
})

function BubbleReactions({
  side = 'bottom',
  align = 'end',
  className,
  ...props
}: React.ComponentProps<'div'> & {
  align?: 'start' | 'end'
  side?: 'top' | 'bottom'
}) {
  return (
    <div
      data-slot="bubble-reactions"
      data-align={align}
      data-side={side}
      className={cn(bubbleReactionsVariants({ side, align }), className)}
      {...props}
    />
  )
}

export { Bubble, BubbleContent, BubbleReactions }
