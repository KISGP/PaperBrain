/**
 * @description 基础按钮：变体只表达语义——default 主操作实底 / ghost 次级与图标钮 / destructive 危险确认。
 * 形状差异（圆形、胶囊、整行、全宽）由调用方 className 覆盖，不新增变体；Slot 取 radix-ui 统一包。
 * 图标尺寸随 size 档（lucide 默认 24px 需显式约束），子元素自设的 size 会被档位类覆盖。
 */

import type * as React from 'react'
import { cn } from '@renderer/lib/cn'
import { Button as skin } from '@renderer/themes/parts/components'
import Surface from '@renderer/themes/Surface'
import { cva, type VariantProps } from 'class-variance-authority'
import { Slot } from 'radix-ui'

const buttonVariants = cva(
  `pb-button group/button inline-flex shrink-0 cursor-pointer items-center whitespace-nowrap select-none disabled:pointer-events-none [&_svg]:pointer-events-none [&_svg]:shrink-0 ${skin.base}`,
  {
    variants: {
      variant: {
        default: skin.primary,
        ghost: skin.ghost,
        destructive: skin.destructive,
      },
      size: {
        'default': `h-(--control-height) ${skin.regularSize}`,
        'sm': `h-(--control-height-sm) ${skin.sm}`,
        'xs': `h-(--control-height-xs) ${skin.xs}`,
        'lg': `h-(--control-height-lg) ${skin.lg}`,
        'icon': `size-(--control-height) justify-center ${skin.icon}`,
        'icon-sm': `size-(--control-height-sm) justify-center ${skin.iconSm}`,
        'icon-xs': `size-(--control-height-xs) justify-center ${skin.iconXs}`,
        'icon-2xs': `size-(--control-height-2xs) justify-center ${skin.icon2xs}`,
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
  backdrop = false,
  ...props
}: React.ComponentProps<'button'>
  & VariantProps<typeof buttonVariants> & {
    asChild?: boolean
    backdrop?: boolean
  }) {
  const Comp = asChild ? Slot.Root : 'button'

  return (
    <Comp
      data-slot="button"
      data-variant={variant}
      data-size={size}
      className={cn(buttonVariants({ variant, size, className }))}
      {...props}
    >
      {backdrop && !asChild
        ? (
            <>
              <Surface variant="toolbar" />
              {props.children}
            </>
          )
        : props.children}
    </Comp>
  )
}

export { Button, buttonVariants }
