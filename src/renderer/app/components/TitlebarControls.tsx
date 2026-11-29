import type { ReactNode } from 'react'
import {
  createContext,

  useCallback,
  useContext,
  useMemo,
  useState,
} from 'react'

/**
 * @description 共享标题栏控件的挂载目标与注册方法。
 */
interface TitlebarControlsContextValue {
  target: HTMLDivElement | null
  registerTarget: (target: HTMLDivElement | null) => void
}

/** @description 共享标题栏控件上下文。 */
const TitlebarControlsContext = createContext<TitlebarControlsContextValue | null>(null)

/**
 * @description 为主窗口页面共享标题栏控件挂载目标。
 */
export function TitlebarControlsProvider({ children }: { children: ReactNode }) {
  const [target, setTarget] = useState<HTMLDivElement | null>(null)
  const registerTarget = useCallback((nextTarget: HTMLDivElement | null) => {
    setTarget(nextTarget)
  }, [])
  const value = useMemo(
    () => ({ target, registerTarget }),
    [target, registerTarget],
  )

  return (
    <TitlebarControlsContext.Provider value={value}>
      {children}
    </TitlebarControlsContext.Provider>
  )
}

/**
 * @description 读取共享标题栏控件挂载目标及其注册方法。
 * @returns 当前挂载节点与注册方法。
 */
export function useTitlebarControls() {
  const context = useContext(TitlebarControlsContext)
  if (!context)
    throw new Error('TitlebarControlsProvider 未挂载。')
  return context
}

/**
 * @description 在页面工具行注册共享窗口控件挂载点。
 */
export function TitlebarControlsSlot() {
  const { registerTarget } = useTitlebarControls()
  const ref = useCallback((target: HTMLDivElement | null) => {
    registerTarget(target)
  }, [registerTarget])

  return (
    <div
      ref={ref}
      className="absolute right-0 top-0 z-[50] flex h-11 w-max items-center [-webkit-app-region:no-drag]"
    />
  )
}
