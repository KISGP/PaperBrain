import type { VariantProps } from 'class-variance-authority'
import type * as React from 'react'
import { cn } from '@renderer/lib/cn'
import { cva } from 'class-variance-authority'
import { Slot } from 'radix-ui'

const badgeVariants = cva(
  'group/badge inline-flex h-5 w-fit shrink-0 items-center justify-center gap-1 overflow-hidden rounded-full px-1.5 text-2xs font-medium whitespace-nowrap [&_svg]:size-3 [&>svg]:pointer-events-none',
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
