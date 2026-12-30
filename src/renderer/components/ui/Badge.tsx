import type * as React from 'react'
import { cn } from '@renderer/lib/cn'
import { Badge as skin } from '@renderer/themes/parts/components'
import { cva, type VariantProps } from 'class-variance-authority'
import { Slot } from 'radix-ui'

const badgeVariants = cva(
  `group/badge inline-flex h-5 w-fit shrink-0 items-center justify-center overflow-hidden whitespace-nowrap [&>svg]:pointer-events-none ${skin.badgeVariants}`,
  {
    variants: {
      variant: {
        default: skin.default,
        secondary: skin.secondary,
        destructive: skin.destructive,
        outline: skin.outline,
        ghost: skin.ghost,
        link: skin.link,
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
