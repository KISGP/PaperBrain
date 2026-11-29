import type { ReactNode } from 'react'
// 模态壳：全屏遮罩 + 居中面板容器；关闭语义与面板布局由调用方参数化，对内容零假设。
import { useEffect } from 'react'
import { cn } from '@/lib/cn'
import { pushEscHandler } from '@/lib/escStack'

interface ModalShellProps {
  /** 遮罩层级（OVERLAY_Z 值） */
  z: number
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
 * @remarks 遮罩关闭统一 onMouseDown + target 判定：按下位置在遮罩空白处才关闭，从面板按下拖到遮罩松开不关闭。
 */
export default function ModalShell({
  z,
  onDismiss,
  dismissOnBackdrop,
  escClose,
  panelClassName,
  backdropClassName = 'bg-black/30',
  ariaLabel,
  ariaLabelledBy,
  children,
}: ModalShellProps) {
  useEffect(() => {
    if (!escClose || !onDismiss)
      return
    // 经仲裁栈挂 Esc:多浮层并存时仅栈顶关闭,不与其他浮层抢同一按键
    return pushEscHandler(onDismiss)
  }, [escClose, onDismiss])

  return (
    <div
      className={cn('fixed inset-0 flex items-center justify-center p-6', backdropClassName)}
      style={{ zIndex: z }}
      role="dialog"
      aria-modal="true"
      aria-label={ariaLabel}
      aria-labelledby={ariaLabelledBy}
      onMouseDown={
        dismissOnBackdrop && onDismiss
          ? (e) => {
              if (e.target === e.currentTarget)
                onDismiss()
            }
          : undefined
      }
    >
      <div
        className={cn(
          'max-w-full rounded-lg border border-panel-border bg-panel shadow-pb-float',
          panelClassName,
        )}
      >
        {children}
      </div>
    </div>
  )
}
