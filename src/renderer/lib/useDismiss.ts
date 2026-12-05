import type React from 'react'
import { useEffect } from 'react'

/**
 * @description popover 开合的外点/Esc 关闭监听。
 * @param open 是否展开。
 * @param ref 根元素引用（外点判定边界）。
 * @param close 关闭回调（须为稳定引用，如 useCallback 包装的 setState）。
 */
export function useDismiss(open: boolean, ref: React.RefObject<HTMLElement | null>, close: () => void) {
  useEffect(() => {
    if (!open)
      return
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node))
        close()
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape')
        close()
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open, ref, close])
}
