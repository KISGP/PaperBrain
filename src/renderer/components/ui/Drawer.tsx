import { cn } from '@renderer/lib/cn'
import { Drawer as skin } from '@renderer/themes/parts/components'
import { OVERLAY_Z } from '@renderer/themes/shared/overlayZ'
import { Dialog } from 'radix-ui'
import { type ComponentProps, type ComponentPropsWithRef } from 'react'

/**
 * @description 提供通用抽屉的 Radix Dialog 根组件。
 */
export const Drawer = Dialog.Root

/**
 * @description 提供打开抽屉的触发器。
 */
export const DrawerTrigger = Dialog.Trigger

/**
 * @description 将抽屉内容挂载到文档浮层容器。
 */
export const DrawerPortal = Dialog.Portal

/**
 * @description 提供关闭抽屉的触发器。
 */
export const DrawerClose = Dialog.Close

type DrawerSide = 'bottom' | 'left' | 'right' | 'top'

/**
 * @description 抽屉遮罩属性。
 */
type DrawerOverlayProps = ComponentPropsWithRef<typeof Dialog.Overlay>

/**
 * @description 绘制抽屉模态遮罩。
 */
export function DrawerOverlay({ className, style, ref, ...props }: DrawerOverlayProps) {
  return (
    <Dialog.Overlay
      ref={ref}
      data-slot="drawer-overlay"
      className={cn('fixed inset-0 app-motion-reduce:[animation-duration:1ms]', skin.DialogOverlay, className)}
      style={{ zIndex: OVERLAY_Z.modal, ...style }}
      {...props}
    />
  )
}

/**
 * @description 抽屉内容属性。
 */
interface DrawerContentProps extends ComponentPropsWithRef<typeof Dialog.Content> {
  side?: DrawerSide
  overlay?: boolean
}

/**
 * @description 提供带滑入动画和焦点管理的抽屉面板。
 */
export function DrawerContent({ className, side = 'right', overlay = true, style, children, ref, ...props }: DrawerContentProps) {
  const sideClassName = {
    bottom: `inset-x-3 bottom-3 max-h-[90vh] w-auto [--pb-drawer-offset-x:0] [--pb-drawer-offset-y:100%] ${skin.bottom}`,
    left: `inset-y-3 left-3 w-[min(24rem,90vw)] [--pb-drawer-offset-x:-100%] [--pb-drawer-offset-y:0] ${skin.left}`,
    right: `inset-y-3 right-3 w-[min(24rem,90vw)] [--pb-drawer-offset-x:100%] [--pb-drawer-offset-y:0] ${skin.right}`,
    top: `inset-x-3 top-3 max-h-[90vh] w-auto [--pb-drawer-offset-x:0] [--pb-drawer-offset-y:-100%] ${skin.top}`,
  }[side]

  return (
    <DrawerPortal>
      {overlay && <DrawerOverlay />}
      <Dialog.Content
        ref={ref}
        data-slot="drawer-content"
        data-side={side}
        className={cn(
          'pb-drawer fixed z-50 flex min-h-0 min-w-0 flex-col overflow-x-hidden overflow-y-auto app-motion-reduce:[animation-duration:1ms]',
          skin.DialogContent,
          sideClassName,
          className,
        )}
        style={{ zIndex: OVERLAY_Z.modal, ...style }}
        {...props}
      >
        {children}
      </Dialog.Content>
    </DrawerPortal>
  )
}

/**
 * @description 排列抽屉标题和说明的页眉。
 */
export function DrawerHeader({ className, ...props }: ComponentProps<'div'>) {
  return (
    <div
      data-slot="drawer-header"
      className={cn('flex flex-col', skin.divBorderB, className)}
      {...props}
    />
  )
}

/**
 * @description 排列抽屉底部操作的页脚。
 */
export function DrawerFooter({ className, ...props }: ComponentProps<'div'>) {
  return (
    <div
      data-slot="drawer-footer"
      className={cn('flex flex-col', skin.divBorderT, className)}
      {...props}
    />
  )
}

/**
 * @description 提供抽屉的可访问标题。
 */
export function DrawerTitle({ className, ...props }: ComponentPropsWithRef<typeof Dialog.Title>) {
  return (
    <Dialog.Title
      data-slot="drawer-title"
      className={cn(skin.DialogTitle, className)}
      {...props}
    />
  )
}

/**
 * @description 提供抽屉的可访问说明。
 */
export function DrawerDescription({ className, ...props }: ComponentPropsWithRef<typeof Dialog.Description>) {
  return (
    <Dialog.Description
      data-slot="drawer-description"
      className={cn(skin.DialogDescription, className)}
      {...props}
    />
  )
}
