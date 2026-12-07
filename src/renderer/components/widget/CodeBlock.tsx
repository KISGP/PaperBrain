/**
 * @description shadcn/ui Code Block（radix 变体，手动复制改造）：代码块容器（行号/复制/换行档）。
 * 改造点：cva 变体由 cn-* 钩子改写为项目令牌具体类；行号栅格类在 Content 内按条件内联（剔除 in-data-* 祖先变体）；
 * 剔除 scroll-fade/scrollbar-* 自定义滚动工具类；图标经 lucide 直引。
 */

import type { VariantProps } from 'class-variance-authority'
import { Button } from '@renderer/components/ui/Button'
import { cn } from '@renderer/lib/cn'
import { cva } from 'class-variance-authority'
import { Check, Copy } from 'lucide-react'
import * as React from 'react'

const codeBlockVariants = cva(
  'group/code-block relative flex w-full min-w-0 flex-col overflow-hidden rounded-lg',
  {
    variants: {
      variant: {
        default: 'border border-hairline bg-chipbg',
        destructive: 'border border-danger/40 bg-danger/10',
      },
    },
    defaultVariants: {
      variant: 'default',
    },
  },
)

function CodeBlock({
  className,
  variant = 'default',
  size = 'default',
  ...props
}: React.ComponentProps<'div'>
  & VariantProps<typeof codeBlockVariants> & { size?: 'default' | 'sm' }) {
  return (
    <div
      data-slot="code-block"
      data-variant={variant}
      data-size={size}
      className={cn(codeBlockVariants({ variant }), size === 'sm' && 'text-xs', className)}
      {...props}
    />
  )
}

function CodeBlockHeader({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="code-block-header"
      className={cn('flex min-w-0 shrink-0 items-center border-b border-hairline px-2 py-1 *:has-[>[data-slot=code-block-title]]:min-w-0', className)}
      {...props}
    />
  )
}

function CodeBlockTitle({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="code-block-title"
      className={cn('min-w-0 truncate text-xs text-faint [&_svg]:pointer-events-none [&_svg]:inline-block [&_svg]:align-middle', className)}
      {...props}
    />
  )
}

function CodeBlockActions({
  className,
  ...props
}: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="code-block-actions"
      className={cn(
        'ms-auto flex shrink-0 items-center opacity-0 transition-opacity group-focus-within/code-block:opacity-100 group-hover/code-block:opacity-100',
        className,
      )}
      {...props}
    />
  )
}

function CodeBlockCopyButton({
  value,
  variant = 'ghost',
  size = 'icon-xs',
  className,
  onClick,
  ...props
}: React.ComponentProps<typeof Button> & { value: string }) {
  const [copied, setCopied] = React.useState(false)

  React.useEffect(() => {
    if (!copied) {
      return
    }

    const timeout = setTimeout(setCopied, 2000, false)
    return () => clearTimeout(timeout)
  }, [copied])

  return (
    <>
      <Button
        data-slot="code-block-copy-button"
        data-copied={copied || undefined}
        variant={variant}
        size={size}
        aria-label={copied ? '已复制' : '复制'}
        className={cn('text-muted', className)}
        onClick={(event) => {
          onClick?.(event)
          navigator.clipboard
            .writeText(value)
            .then(() => setCopied(true))
            .catch(() => {})
        }}
        {...props}
      >
        {copied
          ? <Check />
          : <Copy />}
      </Button>
      <span aria-live="polite" className="sr-only">
        {copied ? '已复制' : ''}
      </span>
    </>
  )
}

function CodeBlockContent({
  className,
  children,
  style,
  wrap = false,
  lineNumbers = false,
  startLine = 1,
  ...props
}: React.ComponentProps<'pre'> & {
  wrap?: boolean
  lineNumbers?: boolean
  startLine?: number
}) {
  return (
    <pre
      data-slot="code-block-content"
      data-wrap={wrap || undefined}
      data-numbered={lineNumbers || undefined}
      dir="ltr"
      tabIndex={0}
      style={{ counterReset: `line ${startLine - 1}`, ...style }}
      className={cn(
        'min-h-0 min-w-0 overflow-auto p-2 text-start font-mono text-xs leading-relaxed text-muted outline-none select-text',
        wrap && 'wrap-break-word whitespace-pre-wrap',
        className,
      )}
      {...props}
    >
      <code
        data-slot="code-block-code"
        className={cn(
          'grid min-h-lh content-start',
          lineNumbers ? 'grid-cols-[auto_1fr]' : 'min-w-max',
          wrap && 'min-w-0',
        )}
      >
        {lineNumbers && typeof children === 'string'
          ? (() => {
              let lineNumber = startLine
              return children
                .replace(/\n$/, '')
                .split('\n')
                .map((line) => {
                  const currentLine = lineNumber++
                  return (
                    <CodeBlockLine key={currentLine} numbered startLine={currentLine}>
                      {line}
                    </CodeBlockLine>
                  )
                })
            })()
          : children}
      </code>
    </pre>
  )
}

function CodeBlockLine({
  className,
  numbered = false,
  startLine,
  children,
  ...props
}: React.ComponentProps<'span'> & {
  numbered?: boolean
  startLine?: number
}) {
  // 空行保留换行符：选区复制时保住空行
  const empty
    = children === undefined
      || children === null
      || children === ''
      || (Array.isArray(children) && children.length === 0)

  return (
    <span
      data-slot="code-block-line"
      className={cn('relative block min-h-lh min-w-0', className)}
      {...props}
    >
      {numbered && (
        <span className="me-3 inline-block w-6 text-end text-faint/70 tabular-nums select-none" aria-hidden>
          {startLine}
        </span>
      )}
      <span data-slot="code-block-line-content" className="min-w-0">
        {empty ? '\n' : children}
      </span>
    </span>
  )
}

function CodeBlockFooter({ className, ...props }: React.ComponentProps<'div'>) {
  return <div data-slot="code-block-footer" className={cn('flex min-w-0 shrink-0 items-center', className)} {...props} />
}

export {
  CodeBlock,
  CodeBlockActions,
  CodeBlockContent,
  CodeBlockCopyButton,
  CodeBlockFooter,
  CodeBlockHeader,
  CodeBlockLine,
  CodeBlockTitle,
}
