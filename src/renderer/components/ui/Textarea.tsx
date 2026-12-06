import type { VariantProps } from 'class-variance-authority'
// 多行输入：外壳与 Input 同源（inputVariants 的 size 档），高度交给 min-h 与调用方 className。
import type * as React from 'react'
import { cn } from '@/lib/cn'
import { inputVariants } from './Input'

function Textarea({
  className,
  size = 'field',
  ...props
}: React.ComponentProps<'textarea'> & VariantProps<typeof inputVariants>) {
  return (
    <textarea
      data-slot="textarea"
      data-size={size}
      className={cn(
        inputVariants({ size }),
        'block h-auto min-h-[4.5rem] resize-none py-2',
        className,
      )}
      {...props}
    />
  )
}

export { Textarea }
