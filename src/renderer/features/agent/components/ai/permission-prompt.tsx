/**
 * @description agent 权限批准条：独立单行卡，宿主渲染在输入卡正上方；无遮罩，仅按钮操作，rawInput 不展示。
 */

import { Button } from '@renderer/components/ui/Button'
import { cn } from '@renderer/lib/cn'
import { logger } from '@renderer/lib/logger'
import { permissionPrompt as skin } from '@renderer/themes/parts/agent'
import { type AgentPermissionRequest } from '@shared/types'
import { ShieldAlert, X } from 'lucide-react'
import { useCallback, useState } from 'react'

// ACP kind → 按钮短文案与 title 完整文案(单一映射);未知 kind 回退 option.name。
const KIND_LABELS: Record<string, { short: string, label: string }> = {
  allow_once: { short: '仅本次', label: '仅本次' },
  allow_always: { short: '始终', label: '始终允许' },
  reject_once: { short: '拒绝', label: '仅本次拒绝' },
  reject_always: { short: '始终拒', label: '始终拒绝' },
}

/**
 * @description 权限批准条：单行展示待批操作与选项按钮。
 * @remarks busy 期间忽略重复点击，回传失败恢复可点并记日志；不经 Esc 取消(误按等效拒绝)，仅按钮操作。
 */
export function PermissionPrompt({
  request,
  onChoice,
}: {
  request: AgentPermissionRequest
  onChoice: (requestId: string, optionId: string | null) => Promise<void>
}) {
  const [busy, setBusy] = useState(false)
  const [previousRequestId, setPreviousRequestId] = useState(request.requestId)
  if (previousRequestId !== request.requestId) {
    setPreviousRequestId(request.requestId)
    setBusy(false)
  }
  const choose = useCallback(
    async (optionId: string | null) => {
      if (busy) {
        logger().warn(`[agent-permission] 忽略重复点击 requestId=${request.requestId} optionId=${optionId ?? 'cancelled'}`)
        return
      }
      logger().info(`[agent-permission] 用户选择 requestId=${request.requestId} optionId=${optionId ?? 'cancelled'}`)
      setBusy(true)
      try {
        await onChoice(request.requestId, optionId)
      }
      catch (error) {
        logger().warn(`[agent-permission] 选择回传失败 requestId=${request.requestId}: ${error instanceof Error
          ? error.message
          : String(error)}`)
        setBusy(false)
      }
    },
    [busy, onChoice, request.requestId],
  )
  const operation = request.toolCall.title || request.toolCall.name || 'Agent 请求执行操作'

  return (
    <div className={cn('flex items-center', skin.container)}>
      <span className={cn('flex flex-none items-center justify-center', skin.label)}>
        <ShieldAlert size={12} />
      </span>
      <span className={cn('flex-none', skin.secondary)}>请求批准</span>
      <span className={cn('min-w-0 flex-1', skin.label2)}>{operation}</span>
      <div className={cn('flex flex-none items-center', skin.container2)}>
        {request.options.map((option, index) => (
          <Button
            variant={index === 0
              ? 'default'
              : 'ghost'}
            size="xs"
            key={option.optionId}
            type="button"
            disabled={busy}
            onClick={() => void choose(option.optionId)}
            title={KIND_LABELS[option.kind]?.label || option.name}
            className={cn(
              index !== 0 && option.kind.startsWith('reject') && skin.action,
            )}
          >
            <span className={cn('max-w-20', skin.label3)}>{KIND_LABELS[option.kind]?.short ?? option.name}</span>
          </Button>
        ))}
        <Button
          variant="ghost"
          size="icon-xs"
          type="button"
          disabled={busy}
          onClick={() => void choose(null)}
          title="取消请求"
          className={cn('flex-none cursor-pointer', skin.action2)}
        >
          <X />
        </Button>
      </div>
    </div>
  )
}
