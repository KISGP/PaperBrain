/**
 * @description shadcn AI Elements Response（本地薄封装）：助手回复正文，Streamdown 流式渲染（GFM + 中文断行 + 数学公式）。
 * 上游建议的「围栏代码块路由 Code Block」依赖 Streamdown 组件替换面，当前版本不支持，代码块维持 Streamdown 自渲染。
 */

import { normalizeMathDelimiters, streamdownLayoutClassName, streamdownPlugins } from '@renderer/features/agent/components/ai/streamdownShared'
import { cn } from '@renderer/lib/cn'
import { response as skin } from '@renderer/themes/parts/agent'
import { useResolvedTheme } from '@renderer/themes/runtime'
import { type ComponentProps, memo } from 'react'
import { Streamdown } from 'streamdown'

export type ResponseProps = ComponentProps<typeof Streamdown>

export const Response = memo(
  ({ className, children, ...props }: ResponseProps) => {
    // 深浅翻转即换 key 重挂载，让已渲染的 mermaid svg 随主题重绘。
    const dark = useResolvedTheme() === 'dark'
    return (
      <Streamdown
        key={dark ? 'dark' : 'light'}
        className={cn(skin.Streamdown, className, streamdownLayoutClassName)}
        plugins={streamdownPlugins}
        {...props}
      >
        {typeof children === 'string'
          ? normalizeMathDelimiters(children)
          : children}
      </Streamdown>
    )
  },
)
Response.displayName = 'Response'
