/**
 * @description shadcn/ui Tooltip（radix 变体，手动复制改造）：悬浮提示。
 * 改造点：原语取 radix-ui 统一包；内容底色改项目面板卡形态（shadcn 的 bg-foreground 反色卡不合项目语言）。
 */

import type * as React from 'react'
import { cn } from '@renderer/lib/cn'
import { Tooltip as skin } from '@renderer/themes/parts/components'
import { Tooltip as TooltipPrimitive } from 'radix-ui'

function TooltipProvider({
  delayDuration = 300,
  ...props
}: React.ComponentProps<typeof TooltipPrimitive.Provider>) {
  return <TooltipPrimitive.Provider data-slot="tooltip-provider" delayDuration={delayDuration} {...props} />
}

function Tooltip({ ...props }: React.ComponentProps<typeof TooltipPrimitive.Root>) {
  return <TooltipPrimitive.Root data-slot="tooltip" {...props} />
}

function TooltipTrigger({
  asChild = true,
  ...props
}: React.ComponentProps<typeof TooltipPrimitive.Trigger>) {
  return <TooltipPrimitive.Trigger data-slot="tooltip-trigger" asChild={asChild} {...props} />
}

function TooltipContent({
  className,
  sideOffset = 4,
  children,
  ...props
}: React.ComponentProps<typeof TooltipPrimitive.Content>) {
  return (
    <TooltipPrimitive.Portal>
      <TooltipPrimitive.Content
        data-slot="tooltip-content"
        sideOffset={sideOffset}
        className={cn(
          'z-50 w-fit max-w-xs origin-(--radix-tooltip-content-transform-origin)',
          skin.TooltipPrimitiveContent,
          className,
        )}
        {...props}
      >
        {children}
        <TooltipPrimitive.Arrow className={cn('z-50 translate-y-[calc(-50%-2px)]', skin.TooltipPrimitiveArrow)} />
      </TooltipPrimitive.Content>
    </TooltipPrimitive.Portal>
  )
}

export { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger }
