/**
 * @description shadcn AI Elements Response（本地薄封装）：助手回复正文，Streamdown 流式渲染（GFM + 中文断行 + 数学公式）。
 * 上游建议的「围栏代码块路由 Code Block」依赖 Streamdown 组件替换面，当前版本不支持，代码块维持 Streamdown 自渲染。
 */

import { normalizeMathDelimiters, streamdownLayoutClassName, streamdownPlugins } from '@renderer/features/agent/components/ai/streamdownShared'
import { cn } from '@renderer/lib/cn'
import { useResolvedTheme } from '@renderer/lib/theme'
import { type ComponentProps, memo } from 'react'
import { Streamdown } from 'streamdown'

export type ResponseProps = ComponentProps<typeof Streamdown>

export const Response = memo(
  ({ className, children, ...props }: ResponseProps) => {
    // 深浅翻转即换 key 重挂载：已渲染的 mermaid svg 随主题重绘（memo 比较器只看 children，主题变化走内部订阅）
    const dark = useResolvedTheme() === 'dark'
    return (
      <Streamdown
        key={dark ? 'dark' : 'light'}
        className={cn('[&>*:first-child]:mt-0 [&>*:last-child]:mb-0', className, streamdownLayoutClassName)}
        plugins={streamdownPlugins}
        {...props}
      >
        {typeof children === 'string'
          ? normalizeMathDelimiters(children)
          : children}
      </Streamdown>
    )
  },
  (prev, next) => prev.children === next.children,
)
Response.displayName = 'Response'
