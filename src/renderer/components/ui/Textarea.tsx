import type * as React from 'react'
import { inputVariants } from '@renderer/components/ui/Input'
import { cn } from '@renderer/lib/cn'
import { Textarea as skin } from '@renderer/themes/parts/components'
import { type VariantProps } from 'class-variance-authority'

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
        'block h-auto min-h-18 resize-none',
        skin.textarea,
        className,
      )}
      {...props}
    />
  )
}

export { Textarea }
