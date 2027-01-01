import { Button } from '@renderer/components/ui/Button'
import ScrollPane from '@renderer/components/ui/ScrollPane'
import { agentReasoningLabel } from '@renderer/features/agent/lib/agentLabels'
import { flattenModelOptions, type ModelChoice } from '@renderer/features/agent/lib/modelOptions'
import { type AgentConfigOption } from '@renderer/features/agent/store'
import { cn } from '@renderer/lib/cn'
import { logger } from '@renderer/lib/logger'
import { modelReasoningMenu as skin } from '@renderer/themes/parts/agent'
import Surface from '@renderer/themes/Surface'
import { Check, ChevronLeft, ChevronRight } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import toast from 'react-hot-toast'
import { ReasoningEffort } from './ReasoningEffort'

interface ModelReasoningMenuProps {
  id: string
  modelOption: AgentConfigOption
  modelLabel: string
  reasoningOption?: AgentConfigOption
  onModelChange?: (value: string) => Promise<void>
  onReasoningChange?: (value: string) => Promise<void>
}

/**
 * @description 在同一弹层中选择模型和推理等级，等级档位由当前 ACP 配置提供。
 */
export function ModelReasoningMenu({ id, modelOption, modelLabel, reasoningOption, onModelChange, onReasoningChange }: ModelReasoningMenuProps) {
  const models = flattenModelOptions(modelOption)
  const levels = reasoningOption
    ? flattenModelOptions(reasoningOption)
    : []
  const currentLevel = levels.findIndex(level => level.value === reasoningOption?.currentValue)
  const hasLevels = levels.length > 0
  const canChooseModel = models.length > 1 && !!onModelChange
  const [view, setView] = useState<'effort' | 'models'>(hasLevels ? 'effort' : 'models')
  const [preview, setPreview] = useState<number | null>(null)
  const [pending, setPending] = useState(false)
  const pendingRef = useRef(false)
  const focusRef = useRef<HTMLButtonElement>(null)
  const showEffort = view === 'effort' && hasLevels
  const displayedLevel = preview ?? currentLevel

  useEffect(() => {
    focusRef.current?.focus({ preventScroll: true })
  }, [showEffort])

  const change = async (kind: 'model' | 'reasoning', value: string) => {
    const callback = kind === 'model'
      ? onModelChange
      : onReasoningChange
    if (!callback || pendingRef.current)
      return
    pendingRef.current = true
    setPending(true)
    try {
      await callback(value)
      if (kind === 'model')
        setView('effort')
    }
    catch (error) {
      const message = error instanceof Error
        ? error.message
        : String(error)
      logger().warn('[agent] 模型或推理等级更新失败:', message)
      toast.error(message)
    }
    finally {
      setPreview(null)
      pendingRef.current = false
      setPending(false)
    }
  }

  const groups = new Map<string | null, ModelChoice[]>()
  for (const model of models) {
    const group = groups.get(model.group)
    if (group)
      group.push(model)
    else groups.set(model.group, [model])
  }
  const focusModelValue = models.find(model => model.value === modelOption.currentValue)?.value ?? models[0]?.value
  const levelLabel = levels[displayedLevel]?.name ?? (typeof reasoningOption?.currentValue === 'string'
    ? reasoningOption.currentValue
    : '未选择')

  return (
    <div
      id={id}
      role="dialog"
      aria-label="模型与推理等级"
      aria-busy={pending}
      className={cn('absolute right-0 bottom-full z-30 w-63', skin.divRounded2xl)}
    >
      <Surface variant="popover" />
      {showEffort
        ? (
            <>
              <div className={cn('flex flex-col items-center', skin.container)}>
                <span className={skin.heading} aria-live="polite">{agentReasoningLabel(levelLabel)}</span>
                {canChooseModel
                  ? (
                      <Button
                        ref={focusRef}
                        variant="ghost"
                        size="xs"
                        type="button"
                        disabled={pending}
                        onClick={() => setView('models')}
                        className={cn('h-6 max-w-full', skin.action)}
                        title={modelLabel}
                      >
                        <span className={skin.label}>{modelLabel}</span>
                        <ChevronRight size={13} className={cn('flex-none', skin.ChevronRight)} />
                      </Button>
                    )
                  : <span className={cn('max-w-full', skin.secondary)} title={modelLabel}>{modelLabel}</span>}
              </div>
              {levels.length > 1 && currentLevel >= 0
                ? (
                    <ReasoningEffort
                      model={modelLabel}
                      levels={levels.map(level => ({
                        ...level,
                        name: agentReasoningLabel(level.name),
                      }))}
                      value={pending ? displayedLevel : currentLevel}
                      disabled={pending || !onReasoningChange}
                      onPreview={index => setPreview(index === currentLevel
                        ? null
                        : index)}
                      onCommit={(index) => {
                        const level = levels[index]
                        if (level && index !== currentLevel) {
                          setPreview(index)
                          void change('reasoning', level.value)
                        }
                        else {
                          setPreview(null)
                        }
                      }}
                    />
                  )
                : currentLevel < 0 && (
                  <div className={cn('flex flex-wrap justify-center', skin.container2)}>
                    {levels.map(level => (
                      <Button
                        key={level.value}
                        variant="ghost"
                        size="xs"
                        type="button"
                        disabled={pending || !onReasoningChange}
                        onClick={() => void change('reasoning', level.value)}
                      >
                        {agentReasoningLabel(level.name)}
                      </Button>
                    ))}
                  </div>
                )}
            </>
          )
        : (
            <>
              <div className={cn('flex items-center', skin.container3)}>
                {hasLevels && (
                  <Button
                    ref={focusRef}
                    variant="ghost"
                    size="icon-xs"
                    type="button"
                    disabled={pending}
                    onClick={() => setView('effort')}
                    aria-label="返回推理等级"
                  >
                    <ChevronLeft />
                  </Button>
                )}
                <span className={skin.label2}>选择模型</span>
              </div>
              <ScrollPane className="max-h-64 **:data-radix-scroll-area-viewport:max-h-64">
                <div className={skin.container4}>
                  {Array.from(groups.entries()).map(([group, items]) => (
                    <div key={group ?? '_'}>
                      {group && <div className={skin.hint}>{group}</div>}
                      {items.map(model => (
                        <Button
                          key={model.value}
                          ref={!hasLevels && model.value === focusModelValue
                            ? focusRef
                            : undefined}
                          variant="ghost"
                          type="button"
                          disabled={pending || !onModelChange}
                          onClick={() => {
                            if (model.value === modelOption.currentValue) {
                              if (hasLevels)
                                setView('effort')
                              return
                            }
                            void change('model', model.value)
                          }}
                          className={cn('flex h-8 w-full items-center justify-between text-left', skin.action2, model.value === modelOption.currentValue && skin.accent)}
                        >
                          <span className={skin.label}>{model.name}</span>
                          {model.value === modelOption.currentValue && <Check size={13} className="flex-none" />}
                        </Button>
                      ))}
                    </div>
                  ))}
                </div>
              </ScrollPane>
            </>
          )}
    </div>
  )
}
