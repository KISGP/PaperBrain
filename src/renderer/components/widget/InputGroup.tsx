import type { VariantProps } from 'class-variance-authority'
// shadcn/ui Input Group（radix 变体，手动复制改造）：输入区容器族（addon 槽 + 内嵌控件）。
// 改造点：cva 变体由 cn-* 钩子改写为项目令牌具体类；addon 点击聚焦逻辑保留；配合 prompt-input 模式使用。
import type * as React from 'react'
import { cva } from 'class-variance-authority'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { Textarea } from '@/components/ui/Textarea'
import { cn } from '@/lib/cn'

function InputGroup({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="input-group"
      role="group"
      className={cn(
        'group/input-group relative flex w-full min-w-0 flex-col rounded-xl border border-panel-border bg-panel-soft px-2 py-1.5 transition-colors outline-none focus-within:border-accent',
        className,
      )}
      {...props}
    />
  )
}

const inputGroupAddonVariants = cva(
  'flex items-center justify-center gap-1 select-none',
  {
    variants: {
      align: {
        'inline-start': 'order-first',
        'inline-end': 'order-last',
        'block-start': 'order-first w-full justify-start pb-1',
        'block-end': 'order-last w-full justify-start pt-1',
      },
    },
    defaultVariants: {
      align: 'inline-start',
    },
  },
)

function InputGroupAddon({
  className,
  align = 'inline-start',
  ...props
}: React.ComponentProps<'div'> & VariantProps<typeof inputGroupAddonVariants>) {
  return (
    <div
      role="group"
      data-slot="input-group-addon"
      data-align={align}
      className={cn(inputGroupAddonVariants({ align }), className)}
      onClick={(e) => {
        if ((e.target as HTMLElement).closest('button')) {
          return
        }
        (e.currentTarget.parentElement?.querySelector('textarea, input') as HTMLElement | null)?.focus()
      }}
      {...props}
    />
  )
}

const inputGroupButtonVariants = cva('flex items-center', {
  variants: {
    size: {
      'xs': 'h-6 px-2 text-xs',
      'sm': 'h-7 px-2.5 text-sm',
      'icon-xs': 'size-6 [&_svg]:size-3',
      'icon-sm': 'size-7 [&_svg]:size-3.5',
    },
  },
  defaultVariants: {
    size: 'xs',
  },
})

function InputGroupButton({
  className,
  type = 'button',
  variant = 'ghost',
  size = 'xs',
  ...props
}: Omit<React.ComponentProps<typeof Button>, 'size'> & VariantProps<typeof inputGroupButtonVariants>) {
  return (
    <Button
      type={type}
      data-size={size}
      variant={variant}
      className={cn(inputGroupButtonVariants({ size }), className)}
      {...props}
    />
  )
}

function InputGroupText({ className, ...props }: React.ComponentProps<'span'>) {
  return <span className={cn('flex items-center [&_svg]:pointer-events-none', className)} {...props} />
}

function InputGroupInput({
  className,
  ...props
}: React.ComponentProps<'input'>) {
  return (
    <Input
      data-slot="input-group-control"
      className={cn('flex-1 border-0 bg-transparent px-0.5 focus:border-0', className)}
      {...props}
    />
  )
}

function InputGroupTextarea({
  className,
  ...props
}: React.ComponentProps<'textarea'>) {
  return (
    <Textarea
      data-slot="input-group-control"
      className={cn('max-h-32 min-h-[2.25rem] flex-1 px-0.5 py-1 text-base leading-relaxed text-text', className)}
      {...props}
    />
  )
}

export { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput, InputGroupText, InputGroupTextarea }
