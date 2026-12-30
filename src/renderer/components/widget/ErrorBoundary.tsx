/**
 * @description 懒加载组件错误边界：chunk 加载/初始化失败时展示可重试界面，避免整窗空白。
 */

import { Button } from '@renderer/components/ui/Button'
import { cn } from '@renderer/lib/cn'
import { logger } from '@renderer/lib/logger'
import { ErrorBoundary as skin } from '@renderer/themes/parts/components'
import { RefreshCw } from 'lucide-react'
import { Component, type ErrorInfo, type ReactNode } from 'react'

interface ErrorBoundaryProps { children: ReactNode, onError?: () => void }
interface ErrorBoundaryState { error: Error | null }

export default class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { error: null }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error }
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    logger().error('[ui] 组件加载失败:', error.message, info.componentStack ?? '')
    this.props.onError?.()
  }

  render(): ReactNode {
    if (!this.state.error)
      return this.props.children
    return (
      <div className={cn('flex h-full flex-col items-center justify-center text-center', skin.container)}>
        <p className={skin.description}>界面加载失败</p>
        <p className={cn('max-w-md', skin.secondary)}>{this.state.error.message}</p>
        <Button
          type="button"
          variant="ghost"
          onClick={() => window.location.reload()}
        >
          <RefreshCw />
          重新加载
        </Button>
      </div>
    )
  }
}
