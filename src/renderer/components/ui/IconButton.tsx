// 图标按钮：方形边框钮，与字段同高同边框。
import type { ReactNode } from 'react'

interface IconButtonProps {
  /** 无可见文字，title 与 aria-label 同源描述用途 */
  label: string
  /** 点击回调 */
  onClick: () => void
  /** 图标内容 */
  children: ReactNode
  /** 是否禁用；禁用时置灰且不响应悬停与点击 */
  disabled?: boolean
}

/**
 * @description 图标按钮：32×32 方形，与字段同高同边框；悬停改用浅底。
 */
export default function IconButton({ label, onClick, children, disabled }: IconButtonProps) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      onClick={onClick}
      disabled={disabled}
      className="flex h-8 w-8 flex-none cursor-pointer items-center justify-center rounded-md border border-chipborder bg-panel text-muted transition-colors hover:bg-hover hover:text-text disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-panel disabled:hover:text-muted"
    >
      {children}
    </button>
  )
}
