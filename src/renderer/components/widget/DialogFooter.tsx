import { Button } from '@renderer/components/ui/Button'
import { cn } from '@renderer/lib/cn'
import { DialogFooter as skin } from '@renderer/themes/parts/components'
import { type ReactNode } from 'react'

interface DialogFooterAction {
  // 按钮文字
  label: ReactNode
  // 点击回调；submit 型确认钮可省略
  onClick?: () => void
  // 文字前的图标
  icon?: ReactNode
  // 禁用态
  disabled?: boolean
}

interface DialogFooterProps {
  // 取消钮（幽灵态）；缺省文案「取消」
  cancel?: Omit<DialogFooterAction, 'label'> & { label?: ReactNode }
  // 确认钮；缺省只有取消钮（仅可关闭的弹窗）。destructive 为红底危险确认，其余为主操作实底
  confirm?: DialogFooterAction & {
    // 红底危险确认
    destructive?: boolean
    // 置于 form 内时以 type=submit 触发表单提交
    submit?: boolean
  }
  // 取消钮左侧的附加钮（如「丢弃」）
  children?: ReactNode
  // 按钮行附加类（上间距、宽度）
  className?: string
}

function DialogFooter({ cancel, confirm, children, className }: DialogFooterProps) {
  return (
    <div className={cn(`flex items-center justify-end ${skin.container}`, className)}>
      {children}
      {cancel
        ? (
            <Button
              type="button"
              variant="ghost"
              onClick={cancel.onClick}
              disabled={cancel.disabled}
            >
              {cancel.icon}
              {cancel.label ?? '取消'}
            </Button>
          )
        : null}
      {confirm
        ? (
            <Button
              type={confirm.submit
                ? 'submit'
                : 'button'}
              variant={confirm.destructive
                ? 'destructive'
                : 'default'}
              onClick={confirm.onClick}
              disabled={confirm.disabled}
            >
              {confirm.icon}
              {confirm.label}
            </Button>
          )
        : null}
    </div>
  )
}

export { DialogFooter }
