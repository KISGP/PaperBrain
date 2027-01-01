/**
 * @description 聊天输入卡与标题栏共用的 Agent 身份及选择菜单。
 */

import * as DropdownMenu from '@radix-ui/react-dropdown-menu'
import BrandIcon from '@renderer/components/ui/BrandIcon'
import { Button } from '@renderer/components/ui/Button'
import ScrollPane from '@renderer/components/ui/ScrollPane'
import { agentIconOf } from '@renderer/features/agent/lib/agentIcons'
import { cn } from '@renderer/lib/cn'
import { agentSelector as skin } from '@renderer/themes/parts/agent'
import Surface from '@renderer/themes/Surface'
import { Bot, Check, ChevronDown } from 'lucide-react'
import { type ReactNode } from 'react'

interface AgentEntry {
  id: string
  name: string
}

function AgentMark({ id }: { id: string }) {
  const icon = agentIconOf(id)
  return icon
    ? <BrandIcon source={icon} className={cn('flex-none', skin.BrandIcon)} />
    : <Bot size={15} className={cn('flex-none', skin.Bot)} />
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
          className={cn('z-50 min-w-48', skin.DropdownMenuContent)}
        >
          <Surface variant="menu" />
          <ScrollPane className="max-h-80 **:data-radix-scroll-area-viewport:max-h-80">
            {agents.map(agent => (
              <DropdownMenu.Item
                key={agent.id}
                onSelect={() => onSelect(agent.id)}
                className={cn('flex cursor-pointer items-center select-none', skin.DropdownMenuItem)}
              >
                <AgentMark id={agent.id} />
                <span className={cn('min-w-0 flex-1', skin.label)}>{agent.name}</span>
                {agent.id === selectedId && <Check size={13} className={cn('flex-none', skin.Check)} />}
              </DropdownMenu.Item>
            ))}
          </ScrollPane>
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
      <span className={cn('min-w-0', skin.heading)}>{displayName}</span>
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
        className={cn('h-7 max-w-48 min-w-0', skin.AgentMenu, className)}
        trigger={(
          <>
            {identity}
            <ChevronDown size={12} className={cn('flex-none', skin.ChevronDown)} />
          </>
        )}
      />
    )
  }
  return (
    <span className={cn('flex max-w-48 min-w-0 items-center', skin.secondary, className)} title={displayName}>
      {identity}
    </span>
  )
}
