/**
 * @description shadcn/ui Message Scroller（radix 变体，手动复制改造）：消息滚动器（自动贴底 + 回底按钮槽）。
 * 改造点：原语取 @shadcn/react/message-scroller；剔除 scroll-fade/scrollbar-* 自定义工具类与 rtl 变体；
 * 回底钮色改项目令牌；render prop 传 Button 档。
 */

import type * as React from 'react'
import { Button } from '@renderer/components/ui/Button'
import { cn } from '@renderer/lib/cn'
import {
  MessageScroller as MessageScrollerPrimitive,
  useMessageScroller,
  useMessageScrollerScrollable,
  useMessageScrollerVisibility,
} from '@shadcn/react/message-scroller'
import { ArrowDown } from 'lucide-react'

function MessageScrollerProvider(
  props: React.ComponentProps<typeof MessageScrollerPrimitive.Provider>,
) {
  return <MessageScrollerPrimitive.Provider {...props} />
}

function MessageScroller({
  className,
  ...props
}: React.ComponentProps<typeof MessageScrollerPrimitive.Root>) {
  return (
    <MessageScrollerPrimitive.Root
      data-slot="message-scroller"
      className={cn('group/message-scroller relative flex size-full min-h-0 flex-col overflow-hidden', className)}
      {...props}
    />
  )
}

function MessageScrollerViewport({
  className,
  ...props
}: React.ComponentProps<typeof MessageScrollerPrimitive.Viewport>) {
  return (
    <MessageScrollerPrimitive.Viewport
      data-slot="message-scroller-viewport"
      className={cn('size-full min-h-0 min-w-0 scrollbar-gutter-stable overflow-y-auto overscroll-contain contain-content', className)}
      {...props}
    />
  )
}

function MessageScrollerContent({
  className,
  ...props
}: React.ComponentProps<typeof MessageScrollerPrimitive.Content>) {
  return (
    <MessageScrollerPrimitive.Content
      data-slot="message-scroller-content"
      className={cn('mx-auto flex h-max min-h-full w-full max-w-180 min-w-0 flex-col gap-3', className)}
      {...props}
    />
  )
}

function MessageScrollerItem({
  className,
  scrollAnchor = false,
  ...props
}: React.ComponentProps<typeof MessageScrollerPrimitive.Item>) {
  return (
    <MessageScrollerPrimitive.Item
      data-slot="message-scroller-item"
      scrollAnchor={scrollAnchor}
      className={cn('min-w-0 shrink-0 [contain-intrinsic-size:auto_10rem] [content-visibility:auto]', className)}
      {...props}
    />
  )
}

// 浮钮外观全部经 render 的 Button 合并（cn 消解 border-0 与 border 的冲突）；原语自身只带状态属性。
const SCROLLER_BUTTON_CLS
  = 'absolute left-1/2 -translate-x-1/2 rounded-full border border-hairline bg-panel text-muted shadow-float transition-[translate,scale,opacity] duration-200 hover:bg-hover hover:text-text data-[active=false]:pointer-events-none data-[active=false]:scale-95 data-[active=false]:opacity-0 data-[active=false]:duration-300 data-[active=true]:translate-y-0 data-[active=true]:scale-100 data-[active=true]:opacity-100 data-[direction=end]:bottom-3 data-[direction=end]:data-[active=false]:translate-y-full data-[direction=start]:top-3 data-[direction=start]:data-[active=false]:-translate-y-full'

function MessageScrollerButton({
  direction = 'end',
  className,
  children,
  render,
  variant = 'ghost',
  size = 'icon-sm',
  ...props
}: React.ComponentProps<typeof MessageScrollerPrimitive.Button>
  & Pick<React.ComponentProps<typeof Button>, 'variant' | 'size'>) {
  return (
    <MessageScrollerPrimitive.Button
      data-slot="message-scroller-button"
      data-direction={direction}
      data-variant={variant}
      data-size={size}
      direction={direction}
      className={render
        ? className
        : undefined}
      render={render ?? (
        <Button
          variant={variant}
          size={size}
          className={cn(SCROLLER_BUTTON_CLS, className)}
        />
      )}
      {...props}
    >
      {children ?? (
        <>
          <ArrowDown size={14} />
          <span className="sr-only">
            {direction === 'end'
              ? '回到底部'
              : '回到顶部'}
          </span>
        </>
      )}
    </MessageScrollerPrimitive.Button>
  )
}

export {
  MessageScroller,
  MessageScrollerButton,
  MessageScrollerContent,
  MessageScrollerItem,
  MessageScrollerProvider,
  MessageScrollerViewport,
  useMessageScroller,
  useMessageScrollerScrollable,
  useMessageScrollerVisibility,
}
