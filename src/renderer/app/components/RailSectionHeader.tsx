import RailMenuTrigger from '@renderer/app/components/RailMenuTrigger'
import { Button } from '@renderer/components/ui/Button'
import { cn } from '@renderer/lib/cn'
import { Rail as skin } from '@renderer/themes/parts/app'
import { ChevronDown, ChevronRight, type LucideIcon } from 'lucide-react'
import { type ReactNode } from 'react'

export const collapsedButtonClass = cn('h-8.5 w-8 flex-none', skin.collapsedButton)

interface SectionToggleProps {
  label: string
  collapsed: boolean
  onToggle: () => void
}

export function RailSectionToggle({ label, collapsed, onToggle }: SectionToggleProps) {
  const title = `${collapsed ? '展开' : '收起'}${label}`
  const Chevron = collapsed ? ChevronRight : ChevronDown
  return (
    <>
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        className={cn('flex-none', skin.sectionToggle)}
        aria-label={title}
        aria-expanded={!collapsed}
        title={title}
        onClick={onToggle}
      >
        <Chevron size={13} />
      </Button>
      <span className={skin.sectionTitle}>{label}</span>
    </>
  )
}

export default function RailSectionHeader({ sideOpen, icon: Icon, renderMenu, ...toggle }: SectionToggleProps & {
  sideOpen: boolean
  icon: LucideIcon
  renderMenu: (close: () => void) => ReactNode
}) {
  return (
    <RailMenuTrigger sideOpen={sideOpen} renderMenu={renderMenu} collapsed={toggle.collapsed} onToggle={toggle.onToggle}>
      {sideOpen
        ? (
            <div className="flex h-6.5 flex-none items-center">
              <RailSectionToggle {...toggle} />
            </div>
          )
        : (
            <Button
              variant="ghost"
              type="button"
              className={cn('flex cursor-pointer items-center justify-center', collapsedButtonClass, skin.menuButton)}
              aria-label={toggle.label}
            >
              <Icon size={17} className="shrink-0" />
            </Button>
          )}
    </RailMenuTrigger>
  )
}
