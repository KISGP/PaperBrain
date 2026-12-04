import { useEffect, useRef } from 'react'

/**
 * @description 事件订阅桥：挂载时批量注册、卸载时统一退订。
 * @param register 注册函数，返回退订函数清单（内部经 listen/api.on 建立订阅）。
 * @remarks 注册函数仅在挂载时执行一次，处理器闭包以挂载时为准——与既有 useEffect([]) 手写订阅同语义；
 *   StrictMode 双挂载由各自的退订函数保证不重复。需要注册失败日志等 richer 语义的桥仍手写（useServerEvents 等）。
 */
export function useIpcEvents(register: () => Array<() => void>): void {
  const registerRef = useRef(register)
  registerRef.current = register
  useEffect(() => {
    const unlistens = registerRef.current()
    return () => {
      for (const un of unlistens)
        un()
    }
  }, [])
}
