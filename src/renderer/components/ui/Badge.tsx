import type { VariantProps } from 'class-variance-authority'
// shadcn/ui Badge（radix 变体，手动复制改造）：小标签。
// 改造点：cva 变体由 cn-* 钩子改写为项目令牌具体类；剔除 focus-visible ring/aria-invalid 档（项目无此体系）。
import type * as React from 'react'
import { cva } from 'class-variance-authority'
import { Slot } from 'radix-ui'
import { cn } from '@/lib/cn'

const badgeVariants = cva(
  'group/badge inline-flex h-5 w-fit shrink-0 items-center justify-center gap-1 overflow-hidden whitespace-nowrap rounded-full px-1.5 text-2xs font-medium [&>svg]:pointer-events-none [&_svg]:size-3',
  {
    variants: {
      variant: {
        default: 'bg-accent text-white',
        secondary: 'bg-chipbg text-muted',
        destructive: 'bg-danger text-white',
        outline: 'border border-panel-border text-muted',
        ghost: 'bg-hover text-text',
        link: 'text-accent underline',
      },
    },
    defaultVariants: {
      variant: 'default',
    },
  },
)

function Badge({
  className,
  variant = 'default',
  asChild = false,
  ...props
}: React.ComponentProps<'span'> & VariantProps<typeof badgeVariants> & { asChild?: boolean }) {
  const Comp = asChild ? Slot.Root : 'span'

  return (
    <Comp
      data-slot="badge"
      data-variant={variant}
      className={cn(badgeVariants({ variant }), className)}
      {...props}
    />
  )
}

export { Badge, badgeVariants }
