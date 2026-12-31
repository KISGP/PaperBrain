import { cn } from '@renderer/lib/cn'
import { pushEscHandler } from '@renderer/lib/escStack'
import { ModalShell as skin } from '@renderer/themes/parts/components'
import { createContext, type ReactElement, type ReactNode, use, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'

/**
 * @description 条件渲染弹窗的可见性与退场完成回调。
 */
interface ModalPresenceState {
  open: boolean
  onExited?: () => void
  keepMounted?: boolean
}

const ModalPresenceContext = createContext<ModalPresenceState | null>(null)

/**
 * @description 让条件渲染的弹窗保留最后一份内容，直到模态壳播完退场。
 * @param props 弹窗内容与可选的永久保留状态。
 * @returns 模态内容的保留容器。
 */
export function ModalPresence({ children, keepMounted = false }: { children: ReactElement | false | '' | null | undefined, keepMounted?: boolean }) {
  const parent = use(ModalPresenceContext)
  const child = children || null
  const [retained, setRetained] = useState(child)
  if (child && child !== retained)
    setRetained(child)

  const release = useCallback(() => setRetained(null), [])
  const open = child !== null && parent?.open !== false
  const onExited = child || keepMounted
    ? undefined
    : release
  const presence = useMemo(() => ({ open, onExited, keepMounted }), [keepMounted, open, onExited])

  return (
    <ModalPresenceContext value={presence}>
      {child ?? retained}
    </ModalPresenceContext>
  )
}

interface ModalShellProps {
  /** 遮罩层级（OVERLAY_Z 值） */
  z: number
  /** 传入时由开合状态驱动过渡，调用方在关闭时保留模态壳和内容。 */
  open?: boolean
  /** 关闭回调：供遮罩点击与 Esc 消费；不传则两者均不启用 */
  onDismiss?: () => void
  /** 允许点击遮罩空白处触发 onDismiss */
  dismissOnBackdrop?: boolean
  /** 允许 Esc 触发 onDismiss */
  escClose?: boolean
  /** 面板 className：宽度 / 内边距 / 高度布局由调用方给足 */
  panelClassName?: string
  /** 遮罩压暗类（默认 bg-black/30；强流程重压暗传 bg-black/40） */
  backdropClassName?: string
  /** 无标题元素时以 aria-label 命名弹窗 */
  ariaLabel?: string
  /** 面板内有标题元素时传其 id */
  ariaLabelledBy?: string
  /** 面板内容 */
  children: ReactNode
}

/**
 * @description 模态壳：遮罩 + 居中面板，只管层级、关闭语义与面板外观。
 * @remarks 关闭过渡结束后卸载内容。遮罩仅在空白处按下时触发关闭。
 */
export default function ModalShell({
  z,
  open = true,
  onDismiss,
  dismissOnBackdrop,
  escClose,
  panelClassName,
  backdropClassName = skin.ModalShell,
  ariaLabel,
  ariaLabelledBy,
  children,
}: ModalShellProps) {
  const presence = use(ModalPresenceContext)
  const visible = open && presence?.open !== false
  const onExited = presence?.onExited
  const keepMounted = presence?.keepMounted === true
  const shellRef = useRef<HTMLDivElement>(null)
  const [present, setPresent] = useState(visible)
  if (visible && !present)
    setPresent(true)

  useEffect(() => {
    if (!visible || !escClose || !onDismiss)
      return
    // 经仲裁栈挂 Esc:多浮层并存时仅栈顶关闭,不与其他浮层抢同一按键
    return pushEscHandler(onDismiss)
  }, [visible, escClose, onDismiss])

  useLayoutEffect(() => {
    if (visible || !present || keepMounted)
      return

    const transition = shellRef.current?.getAnimations().find(
      animation => animation instanceof CSSTransition && animation.transitionProperty === 'opacity',
    )
    let closing = true
    const finishClosing = () => {
      if (!closing)
        return
      setPresent(false)
      onExited?.()
    }
    void Promise.resolve(transition?.finished).then(finishClosing, finishClosing)
    return () => {
      closing = false
    }
  }, [
    keepMounted,
    visible,
    present,
    onExited,
  ])

  if (!present)
    return null

  // 统一挂到 body，避免祖先的玻璃滤镜或变换改变固定定位的参照范围。
  return createPortal(
    <div
      ref={shellRef}
      className={cn('modal-shell fixed inset-0 flex items-center justify-center', skin.container, backdropClassName)}
      style={{
        zIndex: z,
        visibility: keepMounted && !visible
          ? 'hidden'
          : undefined,
      }}
      data-state={visible ? 'open' : 'closed'}
      inert={!visible}
      role="dialog"
      aria-modal="true"
      aria-label={ariaLabel}
      aria-labelledby={ariaLabelledBy}
      onMouseDown={
        visible && dismissOnBackdrop && onDismiss
          ? (e) => {
              if (e.target === e.currentTarget)
                onDismiss()
            }
          : undefined
      }
    >
      <div
        className={cn(
          'modal-shell-panel max-w-full',
          skin.container2,
          panelClassName,
        )}
      >
        {children}
      </div>
    </div>,
    document.body,
  )
}
