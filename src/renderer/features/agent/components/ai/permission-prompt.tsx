import type { AgentPermissionRequest } from '@shared/types'
import { ShieldAlert, X } from 'lucide-react'
// agent 权限批准条：独立单行卡，宿主渲染在输入卡正上方；无遮罩，仅按钮操作，rawInput 不展示。
import { useCallback, useState } from 'react'
import { Button } from '@/components/ui/Button'
import { cn } from '@/lib/cn'
import { logger } from '@/lib/logger'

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
    <div className="mb-2 flex items-center gap-2 rounded-xl border border-panel-border bg-panel px-2.5 py-1.5 shadow-float">
      <span className="flex size-5 flex-none items-center justify-center rounded-md bg-blue-soft text-accent">
        <ShieldAlert size={12} />
      </span>
      <span className="flex-none text-xs text-muted">请求批准</span>
      <span className="min-w-0 flex-1 truncate text-xs text-text">{operation}</span>
      <div className="flex flex-none items-center gap-1">
        {request.options.map((option, index) => (
          <Button
            variant="ghost"
            size="xs"
            key={option.optionId}
            type="button"
            disabled={busy}
            onClick={() => void choose(option.optionId)}
            title={KIND_LABELS[option.kind]?.label || option.name}
            className={cn(
              'cursor-pointer border border-panel-border bg-panel-soft text-text hover:bg-hover',
              index === 0 && 'border-accent bg-accent text-primary-text hover:border-accent hover:bg-accent hover:brightness-105 hover:text-primary-text',
              option.kind.startsWith('reject') && 'hover:border-danger-text hover:text-danger-text',
            )}
          >
            <span className="max-w-20 truncate">{KIND_LABELS[option.kind]?.short ?? option.name}</span>
          </Button>
        ))}
        <Button
          variant="ghost"
          size="icon-xs"
          type="button"
          disabled={busy}
          onClick={() => void choose(null)}
          title="取消请求"
          className="flex-none cursor-pointer rounded-md text-faint"
        >
          <X />
        </Button>
      </div>
    </div>
  )
}
