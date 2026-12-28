/**
 * @description 聊天输入卡与标题栏共用的 Agent 身份及选择菜单。
 */

import * as DropdownMenu from '@radix-ui/react-dropdown-menu'
import BrandIcon from '@renderer/components/ui/BrandIcon'
import { Button } from '@renderer/components/ui/Button'
import { agentIconOf } from '@renderer/features/agent/lib/agentIcons'
import { cn } from '@renderer/lib/cn'
import { Bot, Check, ChevronDown } from 'lucide-react'
import { type ReactNode } from 'react'

interface AgentEntry {
  id: string
  name: string
}

function AgentMark({ id }: { id: string }) {
  const icon = agentIconOf(id)
  return icon
    ? <BrandIcon source={icon} className="size-4 flex-none" />
    : <Bot size={15} className="flex-none text-muted" />
}

/**
 * @description 使用项目的 Radix 菜单展示可用的 Agent。
 */
export function AgentMenu({
  agents,
  selectedId,
  onSelect,
  trigger,
  className,
  label,
  side = 'bottom',
}: {
  agents: readonly AgentEntry[]
  selectedId?: string
  onSelect: (id: string) => void
  trigger: ReactNode
  className?: string
  label: string
  side?: 'top' | 'bottom'
}) {
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild disabled={agents.length === 0}>
        <Button
          variant="ghost"
          type="button"
          className={cn('[-webkit-app-region:no-drag]', className)}
          aria-label={label}
        >
          {trigger}
        </Button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align="start"
          side={side}
          sideOffset={4}
          className="z-50 max-h-80 min-w-48 overflow-y-auto rounded-md border border-panel-border bg-panel p-1 text-sm text-text shadow-pb-float"
        >
          {agents.map(agent => (
            <DropdownMenu.Item
              key={agent.id}
              onSelect={() => onSelect(agent.id)}
              className="flex cursor-pointer items-center gap-2 rounded px-2 py-1.5 outline-none select-none data-highlighted:bg-hover"
            >
              <AgentMark id={agent.id} />
              <span className="min-w-0 flex-1 truncate">{agent.name}</span>
              {agent.id === selectedId && <Check size={13} className="flex-none text-accent" />}
            </DropdownMenu.Item>
          ))}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  )
}

/**
 * @description 提供选择回调时可切换 Agent，否则只读显示身份。
 */
export function AgentIdentity({
  id,
  name,
  agents,
  onChange,
  className,
}: {
  id: string
  name?: string
  agents: readonly AgentEntry[]
  onChange?: (id: string) => void
  className?: string
}) {
  if (!id)
    return null
  const displayName = name ?? agents.find(agent => agent.id === id)?.name ?? id
  const identity = (
    <>
      <AgentMark id={id} />
      <span className="min-w-0 truncate font-semibold">{displayName}</span>
    </>
  )
  if (onChange && agents.length > 0) {
    return (
      <AgentMenu
        agents={agents}
        selectedId={id}
        onSelect={next => next !== id && onChange(next)}
        label={`选择 Agent，当前为 ${displayName}`}
        side="top"
        className={cn('h-7 max-w-48 min-w-0 gap-1.5 rounded-full px-2.5 text-sm text-text', className)}
        trigger={(
          <>
            {identity}
            <ChevronDown size={12} className="flex-none text-faint" />
          </>
        )}
      />
    )
  }
  return (
    <span className={cn('flex max-w-48 min-w-0 items-center gap-1.5 px-2.5 text-sm text-muted', className)} title={displayName}>
      {identity}
    </span>
  )
}
