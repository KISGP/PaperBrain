import type { ErrorInfo, ReactNode } from 'react'
// 懒加载组件错误边界：chunk 加载/初始化失败时展示可重试界面，避免整窗空白。
import { Component } from 'react'
import { logger } from '@/lib/logger'

interface ErrorBoundaryProps { children: ReactNode }
interface ErrorBoundaryState { error: Error | null }

export default class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { error: null }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error }
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    logger().error('[ui] 组件加载失败:', error.message, info.componentStack ?? '')
  }

  render(): ReactNode {
    if (!this.state.error)
      return this.props.children
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center">
        <p className="text-base text-text">界面加载失败</p>
        <p className="max-w-md text-sm text-muted">{this.state.error.message}</p>
        <button
          type="button"
          className="cursor-pointer rounded-md border border-panel-border px-3 py-1.5 text-sm text-text hover:bg-hover"
          onClick={() => window.location.reload()}
        >
          重新加载
        </button>
      </div>
    )
  }
}
