import { useEffect } from 'react'
import { listen } from '@/lib/ipc'
import { logger } from '@/lib/logger'
import { useLatexEngineDownload } from '../store/engineDownload'

/**
 * @description 订阅 Tectonic 引擎安装进度事件，驱动引擎下载任务状态。
 * @remarks 监听同步注册，StrictMode 双挂载与卸载都由 cleanup 完整退订；注册失败时释放已注册项并记录日志。
 */
export function useLatexEngineEvents(): void {
  useEffect(() => {
    const unlistens: Array<() => void> = []
    const release = (): void => {
      unlistens.splice(0).forEach(un => un())
    }
    try {
      unlistens.push(
        listen<{ phase?: string, received?: number, total?: number }>('latex-engine-progress', (e) => {
          const p = e.payload
          const state = useLatexEngineDownload.getState()
          if (p.phase === 'start')
            state.start()
          else if (p.phase === 'download')
            state.progress(p.received ?? 0, p.total ?? 0)
          else if (p.phase === 'done' || p.phase === 'failed' || p.phase === 'cancelled')
            state.clear()
        }),
      )
    }
    catch (error) {
      // 事件桥注册失败：记录真因，引擎安装进度不再更新
      release()
      logger().error(
        '[latex] 引擎安装事件桥注册失败:',
        error instanceof Error
          ? error.message
          : String(error),
      )
    }
    return release
  }, [])
}
