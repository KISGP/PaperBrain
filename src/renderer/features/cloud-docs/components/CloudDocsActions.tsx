import * as DropdownMenu from '@radix-ui/react-dropdown-menu'
import { Button } from '@renderer/components/ui/Button'
import { CLOUD_DOCS_FOCUS_CLS } from '@renderer/features/cloud-docs/components/layout'
import { cn } from '@renderer/lib/cn'
import { CloudDocsActions as skin } from '@renderer/themes/parts/cloudDocs'
import { MENU_PANEL_CLS } from '@renderer/themes/shared/menu'
import Surface from '@renderer/themes/Surface'
import { MoreHorizontal, RefreshCw } from 'lucide-react'
import { type ReactNode } from 'react'

export function CloudDocsToolbar({ leading, refreshing, onRefresh, children }: {
  leading: ReactNode
  refreshing: boolean
  onRefresh: () => void
  children?: ReactNode
}) {
  return (
    <div className={cn('flex shrink-0 flex-wrap items-center', skin.container)}>
      <div className="min-w-0 flex-[1_1_12rem]">{leading}</div>
      <div className={cn('flex shrink-0 items-center', skin.container2)}>
        <Button
          type="button"
          size="icon"
          variant="ghost"
          aria-label="刷新文档列表"
          title="刷新文档列表"
          className={cn(skin.action, CLOUD_DOCS_FOCUS_CLS)}
          disabled={refreshing}
          onClick={onRefresh}
        >
          <RefreshCw aria-hidden="true" className={refreshing ? skin.RefreshCw : undefined} />
        </Button>
        {children}
      </div>
    </div>
  )
}

export function CloudDocActionsMenu({ name, disabled, children }: {
  name: string
  disabled: boolean
  children: ReactNode
}) {
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>
        <Button
          type="button"
          size="icon-sm"
          variant="ghost"
          aria-label={`${name}的更多操作`}
          title="更多操作"
          disabled={disabled}
          className={cn(skin.action2, CLOUD_DOCS_FOCUS_CLS)}
        >
          <MoreHorizontal aria-hidden="true" />
        </Button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content align="end" sideOffset={4} className={MENU_PANEL_CLS}>
          <Surface variant="menu" />
          {children}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  )
}
