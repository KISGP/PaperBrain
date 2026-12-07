/** @description 折叠内容在收起过渡完成后卸载。 */

import type * as React from 'react'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@radix-ui/react-collapsible'
import { cn } from '@renderer/lib/cn'
import { ChevronRight } from 'lucide-react'
import { createContext, use, useLayoutEffect, useRef, useState } from 'react'

const TraceOpenContext = createContext(false)

function Trace({ className, ...props }: React.ComponentProps<'div'>) {
  return <div data-slot="trace" className={cn('flex w-full min-w-0 flex-col', className)} {...props} />
}

function TraceLine({
  className,
  status,
  ...props
}: React.ComponentProps<'span'> & {
  status?: 'running' | 'error' | 'pending'
}) {
  return (
    <span
      data-slot="trace-line"
      data-status={status}
      className={cn(
        'flex w-fit max-w-full min-w-0 items-center gap-1.5 text-muted transition-colors data-[status=error]:text-danger-text data-[status=pending]:opacity-60 data-[status=running]:*:data-[slot=trace-title]:shimmer',
        className,
      )}
      {...props}
    />
  )
}

function TraceIcon({ className, ...props }: React.ComponentProps<'span'>) {
  return (
    <span
      data-slot="trace-icon"
      aria-hidden="true"
      className={cn('flex shrink-0 items-center justify-center [&_svg]:pointer-events-none', className)}
      {...props}
    />
  )
}

function TraceTitle({ className, ...props }: React.ComponentProps<'span'>) {
  return (
    <span
      data-slot="trace-title"
      className={cn('min-w-0 truncate', className)}
      {...props}
    />
  )
}

function TraceDescription({ className, ...props }: React.ComponentProps<'span'>) {
  return (
    <span
      data-slot="trace-description"
      className={cn('shrink-0 text-faint tabular-nums', className)}
      {...props}
    />
  )
}

function TraceCollapsible({
  className,
  defaultOpen = false,
  onOpenChange,
  open: controlledOpen,
  ...props
}: Omit<React.ComponentProps<typeof Collapsible>, 'asChild' | 'open'>
  & (
    | { open?: undefined }
    | {
      open: boolean
      onOpenChange: NonNullable<React.ComponentProps<typeof Collapsible>['onOpenChange']>
    }
  )) {
  const [uncontrolledOpen, setUncontrolledOpen] = useState(defaultOpen)
  const open = controlledOpen ?? uncontrolledOpen

  return (
    <TraceOpenContext value={open}>
      <Collapsible
        data-slot="trace-collapsible"
        className={cn('flex w-full min-w-0 flex-col', className)}
        {...props}
        open={open}
        onOpenChange={(nextOpen) => {
          if (controlledOpen === undefined)
            setUncontrolledOpen(nextOpen)
          onOpenChange?.(nextOpen)
        }}
      />
    </TraceOpenContext>
  )
}

function TraceCollapsibleTrigger({
  className,
  children,
  ...props
}: Omit<React.ComponentProps<typeof CollapsibleTrigger>, 'asChild'>) {
  return (
    <CollapsibleTrigger
      data-slot="trace-collapsible-trigger"
      className={cn(
        'group/trace-collapsible-trigger flex w-fit max-w-full min-w-0 cursor-pointer items-center gap-1.5 text-left text-muted transition-colors outline-none hover:text-text has-data-[status=error]:text-danger-text',
        className,
      )}
      {...props}
    >
      {children}
      <TraceIcon className="transition-transform group-aria-expanded/trace-collapsible-trigger:rotate-90">
        <ChevronRight size={12} />
      </TraceIcon>
    </CollapsibleTrigger>
  )
}

function TraceCollapsibleContent({
  className,
  children,
  forceMount,
  ...props
}: Omit<React.ComponentProps<typeof CollapsibleContent>, 'asChild'>) {
  const open = use(TraceOpenContext)
  const viewportRef = useRef<HTMLDivElement>(null)
  const [keepContent, setKeepContent] = useState(open)
  if (open && !keepContent)
    setKeepContent(true)

  useLayoutEffect(() => {
    if (open || !keepContent)
      return

    const transition = viewportRef.current?.getAnimations()[0]
    let closing = true
    const finishClosing = () => {
      if (closing)
        setKeepContent(false)
    }
    void Promise.resolve(transition?.finished).then(finishClosing, finishClosing)
    return () => {
      closing = false
    }
  }, [open, keepContent])

  // Radix 测量尺寸时会暂停宿主的过渡，高度过渡放在内层。
  return (
    <CollapsibleContent
      data-slot="trace-collapsible-content"
      className="min-w-0"
      {...props}
      forceMount
    >
      <div ref={viewportRef} className="trace-collapsible-viewport" inert={!open}>
        {(open || keepContent || forceMount) && (
          <div
            data-slot="trace-collapsible-content-inner"
            className={cn('min-w-0 wrap-break-word text-muted', className)}
          >
            {children}
          </div>
        )}
      </div>
    </CollapsibleContent>
  )
}

export {
  Trace,
  TraceCollapsible,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
  TraceDescription,
  TraceIcon,
  TraceLine,
  TraceTitle,
}
