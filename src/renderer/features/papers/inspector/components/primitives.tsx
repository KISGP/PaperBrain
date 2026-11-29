// 抽屉骨架件：分区容器与顶部图标按钮。
import type React from 'react'
import { ChevronRight } from 'lucide-react'
import { Button } from '@/components/ui/Button'
import { cn } from '@/lib/cn'

/* 分区骨架：微标签 + 细分隔线（Notion 式极简，块间靠 border-t 与留白分隔） */
export function Section({
  label,
  action,
  children,
  collapsible,
  collapsed,
  onToggle,
}: {
  label: string
  action?: React.ReactNode
  children: React.ReactNode
  collapsible?: boolean
  collapsed?: boolean
  onToggle?: () => void
}) {
  return (
    <section className="border-t border-hairline px-4 py-3 relative">
      <div className={cn('flex items-center justify-between gap-2', !collapsed && 'mb-2')}>
        <div className="flex items-start gap-1">
          {collapsible
            ? (
                <Button
                  type="button"
                  aria-expanded={!collapsed}
                  aria-label={(collapsed ? '展开' : '折叠') + label}
                  onClick={onToggle}
                  variant="ghost"
                  size="icon-xs"
                  className="size-4 p-0 [&_svg]:size-2.5"
                >

                  <ChevronRight
                    size={13}
                    className={cn('transition-transform duration-150', !collapsed && 'rotate-90')}
                  />
                </Button>
              )
            : null}
          <span className="text-xs font-medium text-faint">{label}</span>
        </div>
        {action ?? null}
      </div>
      {collapsed ? null : children}
    </section>
  )
}

/* 顶部图标操作按钮（ghost，title 作 tooltip） */
export function IconBtn({
  title,
  onClick,
  children,
  disabled,
  className,
}: {
  title: string
  onClick?: (e: React.MouseEvent) => void
  children: React.ReactNode
  disabled?: boolean
  className?: string
}) {
  return (
    <Button variant="ghost" size="icon-sm" aria-label={title} title={title} onClick={onClick} disabled={disabled} className={className}>
      {children}
    </Button>
  )
}
