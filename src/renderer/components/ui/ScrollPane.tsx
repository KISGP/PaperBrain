/**
 * @description 覆盖式滚动容器：原生滚动 + Radix ScrollArea 覆盖式滚动条，滚动条不占布局宽度，
 * 内容宽度在是否溢出两种状态下恒定。滑块只在滚动期间出现（停手约 1s 后隐藏）。
 * 容器高度由父级 flex 分配，Viewport 恒为滚动主体。
 */

import { cn } from '@renderer/lib/cn'
import { ScrollArea } from 'radix-ui'
import { type ReactNode, type Ref, type UIEventHandler } from 'react'

export default function ScrollPane({
  children,
  className,
  rootRef,
  viewportRef,
  viewportClassName,
  onScroll,
  horizontal = false,
}: {
  children: ReactNode
  /** 根元素类名：承担尺寸与 flex 占位（高度约束由调用方给出）。 */
  className?: string
  /** 根元素 ref。 */
  rootRef?: Ref<HTMLDivElement>
  /** 滚动主体 ref：程序化改滚动位置或作为虚拟列表 scrollElement 时使用。 */
  viewportRef?: Ref<HTMLDivElement>
  /** 滚动主体的内边距与内容布局。 */
  viewportClassName?: string
  /** 监听滚动主体的位置变化。 */
  onScroll?: UIEventHandler<HTMLDivElement>
  /** 同时允许横向滚动。 */
  horizontal?: boolean
}) {
  return (
    <ScrollArea.Root
      ref={rootRef}
      type="scroll"
      className={cn('relative overflow-hidden', className)}
    >
      <ScrollArea.Viewport ref={viewportRef} className={cn('size-full', viewportClassName)} onScroll={onScroll}>
        {children}
      </ScrollArea.Viewport>
      <ScrollArea.Scrollbar
        orientation="vertical"
        className="z-30 flex w-2.5 touch-none select-none"
      >
        <ScrollArea.Thumb className="relative flex-1 rounded-full border-2 border-transparent bg-scrollbar bg-clip-content hover:bg-scrollbar-hover" />
      </ScrollArea.Scrollbar>
      {horizontal && (
        <ScrollArea.Scrollbar orientation="horizontal" className="z-30 flex h-2.5 touch-none flex-col select-none">
          <ScrollArea.Thumb className="relative flex-1 rounded-full border-2 border-transparent bg-scrollbar bg-clip-content hover:bg-scrollbar-hover" />
        </ScrollArea.Scrollbar>
      )}
    </ScrollArea.Root>
  )
}
