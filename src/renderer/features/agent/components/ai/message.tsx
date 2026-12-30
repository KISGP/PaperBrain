/**
 * @description shadcn/ui Message（radix 变体，手动复制改造）：消息行容器族（对齐方向/头像/内容/头尾槽）。
 * 改造点：shadcn 令牌类→项目令牌、剔除 cn-* 主题钩子与 rtl 变体。
 */

import type * as React from 'react'
import { cn } from '@renderer/lib/cn'
import { message as skin } from '@renderer/themes/parts/agent'

function MessageGroup({ className, ...props }: React.ComponentProps<'div'>) {
  return <div data-slot="message-group" className={cn('flex min-w-0 flex-col', className)} {...props} />
}

function Message({
  className,
  align = 'start',
  ...props
}: React.ComponentProps<'div'> & { align?: 'start' | 'end' }) {
  return (
    <div
      data-slot="message"
      data-align={align}
      className={cn('group/message relative flex w-full min-w-0 data-[align=end]:flex-row-reverse', className)}
      {...props}
    />
  )
}

function MessageAvatar({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="message-avatar"
      className={cn(`flex w-fit shrink-0 items-center justify-center self-end overflow-hidden ${skin.container}`, className)}
      {...props}
    />
  )
}

function MessageContent({ className, ...props }: React.ComponentProps<'div'>) {
  return <div data-slot="message-content" className={cn('flex w-full min-w-0 flex-col wrap-break-word', className)} {...props} />
}

function MessageHeader({ className, ...props }: React.ComponentProps<'div'>) {
  return <div data-slot="message-header" className={cn('flex max-w-full min-w-0 items-center', className)} {...props} />
}

function MessageFooter({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="message-footer"
      className={cn('flex max-w-full min-w-0 items-center group-data-[align=end]/message:justify-end', className)}
      {...props}
    />
  )
}

export { Message, MessageAvatar, MessageContent, MessageFooter, MessageGroup, MessageHeader }
