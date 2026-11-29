import type { ComponentProps } from 'react'
// shadcn AI Elements Response（本地薄封装）：助手回复正文，Streamdown 流式渲染（GFM + 中文断行 + 数学公式）。
// 上游建议的「围栏代码块路由 Code Block」依赖 Streamdown 组件替换面，当前版本不支持，代码块维持 Streamdown 自渲染。
import { memo } from 'react'
import { Streamdown } from 'streamdown'
import { cn } from '@/lib/cn'
import { normalizeMathDelimiters, streamdownPlugins } from './streamdownShared'

export type ResponseProps = ComponentProps<typeof Streamdown>

export const Response = memo(
  ({ className, children, ...props }: ResponseProps) => (
    <Streamdown
      className={cn('[&>*:first-child]:mt-0 [&>*:last-child]:mb-0', className)}
      plugins={streamdownPlugins}
      {...props}
    >
      {typeof children === 'string'
        ? normalizeMathDelimiters(children)
        : children}
    </Streamdown>
  ),
  (prev, next) => prev.children === next.children,
)
Response.displayName = 'Response'
