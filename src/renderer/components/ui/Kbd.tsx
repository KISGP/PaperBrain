import { cn } from '@renderer/lib/cn'
import { type ComponentProps } from 'react'

/**
 * @description 显示单个键位的键帽。
 */
export function Kbd({ className, ...props }: ComponentProps<'kbd'>) {
  return (
    <kbd
      className={cn(
        'inline-flex min-h-5 min-w-5 items-center justify-center rounded border border-chipborder bg-chipbg px-1 font-sans text-xs leading-none font-medium text-muted',
        className,
      )}
      {...props}
    />
  )
}

/**
 * @description 将同时按下的键位排列成一组。
 */
export function KbdGroup({ className, ...props }: ComponentProps<'span'>) {
  return <span className={cn('inline-flex items-center gap-0.5', className)} {...props} />
}
