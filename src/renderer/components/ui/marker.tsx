import { cn } from '@renderer/lib/cn'
import { marker as skin } from '@renderer/themes/parts/components'
import { type ComponentProps } from 'react'

type MarkerVariant = 'default' | 'border' | 'separator'

export function Marker({
  className,
  variant = 'default',
  ...props
}: ComponentProps<'div'> & { variant?: MarkerVariant }) {
  return (
    <div
      data-slot="marker"
      data-variant={variant}
      className={cn(
        'group/marker relative flex min-w-0 items-center text-start',
        skin.container,
        variant === 'border' && skin.pb2,
        variant === 'separator' && ['before:h-px before:min-w-4 before:flex-1 after:h-px after:min-w-4 after:flex-1', skin.container2],
        className,
      )}
      {...props}
    />
  )
}

export function MarkerIcon({ className, ...props }: ComponentProps<'span'>) {
  return (
    <span
      data-slot="marker-icon"
      aria-hidden="true"
      className={cn('shrink-0', className)}
      {...props}
    />
  )
}

export function MarkerContent({ className, ...props }: ComponentProps<'span'>) {
  return (
    <span
      data-slot="marker-content"
      className={cn('min-w-0', className)}
      {...props}
    />
  )
}
