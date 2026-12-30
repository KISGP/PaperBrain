/**
 * @description 抽屉骨架件：分区容器与顶部图标按钮。
 */

import type React from 'react'
import { Button } from '@renderer/components/ui/Button'
import { cn } from '@renderer/lib/cn'
import { primitives as skin } from '@renderer/themes/parts/papers'
import { ChevronRight } from 'lucide-react'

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
    <section className={cn('relative', skin.sectionBorderT)}>
      <div className={cn(`flex items-center justify-between ${skin.container}`, !collapsed && skin.container2)}>
        <div className={cn('flex items-start', skin.container3)}>
          {collapsible
            ? (
                <Button
                  type="button"
                  aria-expanded={!collapsed}
                  aria-label={(collapsed ? '展开' : '折叠') + label}
                  onClick={onToggle}
                  variant="ghost"
                  size="icon-2xs"
                  className={skin.action}
                >
                  <ChevronRight
                    className={cn(skin.ChevronRight, !collapsed && skin.ChevronRight2)}
                  />
                </Button>
              )
            : null}
          <span className={skin.label}>{label}</span>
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
