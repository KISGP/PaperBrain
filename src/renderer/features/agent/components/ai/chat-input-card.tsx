/**
 * @description 聊天输入卡（L3 定稿）：卡内顶行「对话对象」（agent 身份，细分隔线压底）、中行 textarea、
 * 底行显示 Agent 模式、模型与发送操作。选择器全部 ghost 钮；菜单向上弹。
 * Enter 提交 / Shift+Enter 换行在组件内处理；busy 时发送钮切换为停止钮。
 */

import BrandIcon from '@renderer/components/ui/BrandIcon'
import { Button } from '@renderer/components/ui/Button'
import { Textarea } from '@renderer/components/ui/Textarea'
import { ModelReasoningMenu } from '@renderer/features/agent/components/ai/model-reasoning-menu'
import { ContextUsageMeter } from '@renderer/features/agent/components/ContextUsageMeter'
import { flattenModelOptions, type ModelChoice } from '@renderer/features/agent/lib/modelOptions'
import { type AgentAvailability, type AgentConfigOption, type ChatAttachDraft } from '@renderer/features/agent/store'
import { agentIconOf } from '@renderer/lib/agentIcons'
import { cn } from '@renderer/lib/cn'
import { isImeComposing } from '@renderer/lib/imeGuard'
import { logger } from '@renderer/lib/logger'
import { type AgentContextUsage, type AgentModeState } from '@shared/types'
import { ArrowUp, Bot, Check, ChevronDown, ImageOff, Loader, Paperclip, RefreshCw, ShieldAlert, Square, X } from 'lucide-react'
import { useEffect, useId, useMemo, useRef, useState } from 'react'
import Zmage from 'react-zmage'

const MENU_CLS
  = 'absolute bottom-full left-0 z-30 mb-1.5 min-w-[190px] max-h-72 overflow-y-auto rounded-lg border border-panel-border bg-panel py-1 shadow-float'
/**
 * @description 取配置项里当前选中的模型显示名（兼容扁平与分组两结构）。
 */
function modelLabelOf(opt: AgentConfigOption): { label: string, selectable: boolean } {
  const choices = flattenModelOptions(opt)
  const hit = choices.find(c => c.value === opt.currentValue)
  if (!hit) {
    const fallback = typeof opt.currentValue === 'string'
      ? opt.currentValue
      : ''
    return {
      label: choices.length ? '选择模型' : fallback,
      selectable: choices.length > 1,
    }
  }
  return {
    label: hit.group
      ? `${hit.group} · ${hit.name}`
      : hit.name,
    selectable: choices.length > 1,
  }
}

/**
 * @description 聊天输入卡接收的内容、连接状态与交互回调。
 */
export interface ChatInputCardProps {
  value: string
  onValueChange: (v: string) => void
  /** Enter 提交（Shift+Enter 换行由组件处理） */
  onSubmit: () => void
  busy: boolean
  /** 生成中禁用输入（单飞等其他会话占用时） */
  disabled?: boolean
  placeholder: string
  /** agent 菜单清单（宿主已过滤可用项）；空数组或未给 onAgentChange 时收件人行退化为只读展示 */
  agents: AgentAvailability[]
  agentId: string
  /** 切换 agent（宿主定义语义：面板=新建会话、全局页=空会话原地换绑） */
  onAgentChange?: (id: string) => void
  // 连接进行中或失败时替代模型选择器显示的状态。
  connectionStatus?: { kind: 'connecting' } | { kind: 'failed', message: string }
  // 点击连接失败状态后重试。
  onRetryConnection?: () => void
  modelOption?: AgentConfigOption
  onModelChange?: (v: string) => Promise<void>
  /** 当前 ACP 推理等级配置项（category=thought_level）。 */
  reasoningOption?: AgentConfigOption
  /** 选择一个 ACP 推理等级值。 */
  onReasoningChange?: (v: string) => Promise<void>
  /** 当前 ACP 会话最近一次上报的上下文用量。 */
  contextUsage?: AgentContextUsage | null
  modeOption?: AgentConfigOption
  modeState?: AgentModeState | null
  onModeOptionChange?: (configId: string, value: string) => void
  onModeChange?: (modeId: string) => void
  /** 引用 chip 行数据（「添加到聊天」插入的草稿）；空/未给时不渲染该行 */
  attachChips?: ChatAttachDraft[]
  /** 移除单条引用 chip */
  onRemoveChip?: (id: string) => void
  /** 添加图片附件；提供时启用文件选择、粘贴与拖放。 */
  onAddImages?: (files: File[]) => void
  /** 数值变化即聚焦 textarea（插入引用后的聚焦信号） */
  focusSignal?: number
  /** busy 时发送钮切换为停止钮，点击触发 */
  onCancel: () => void
  className?: string
}

/**
 * @description 全局聊天页与阅读窗面板共用的输入卡。
 * @remarks 连接状态占用模型选择器位置；连接完成且提供模型配置时显示模型选择器。
 */
export function ChatInputCard({
  value,
  onValueChange,
  onSubmit,
  busy,
  disabled,
  placeholder,
  agents,
  agentId,
  onAgentChange,
  connectionStatus,
  onRetryConnection,
  modelOption,
  onModelChange,
  reasoningOption,
  onReasoningChange,
  contextUsage,
  modeOption,
  modeState,
  onModeOptionChange,
  onModeChange,
  attachChips,
  onRemoveChip,
  onAddImages,
  focusSignal,
  onCancel,
  className,
}: ChatInputCardProps) {
  const [seg, setSeg] = useState<'agent' | 'model' | 'mode' | null>(null)
  const modelMenuId = useId()
  const modelMenuRef = useRef<HTMLDivElement>(null)
  const modelTriggerRef = useRef<HTMLButtonElement>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const imageInputRef = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (!seg)
      return
    const onDown = (e: MouseEvent) => {
      if (seg === 'model' && !modelMenuRef.current?.contains(e.target as Node))
        setSeg(null)
      else if (!(e.target as HTMLElement).closest('[data-chat-input]'))
        setSeg(null)
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (seg === 'model' && e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        setSeg(null)
        modelTriggerRef.current?.focus()
      }
    }
    const onFocus = (e: FocusEvent) => {
      if (seg === 'model' && !modelMenuRef.current?.contains(e.target as Node))
        setSeg(null)
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKeyDown, true)
    document.addEventListener('focusin', onFocus)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKeyDown, true)
      document.removeEventListener('focusin', onFocus)
    }
  }, [seg])
  useEffect(() => {
    if (focusSignal)
      textareaRef.current?.focus()
  }, [focusSignal])

  const cur = agents.find(a => a.id === agentId)
  const curIcon = cur
    ? agentIconOf(cur.id)
    : null
  const reasoningChoices = useMemo<ModelChoice[]>(() => (reasoningOption
    ? flattenModelOptions(reasoningOption)
    : []), [reasoningOption])
  const modeChoices = useMemo<ModelChoice[]>(() => (modeOption
    ? flattenModelOptions(modeOption)
    : []), [modeOption])
  const activeModeOption = modeOption && modeChoices.length > 0
    ? modeOption
    : undefined
  const { label: modelLabel, selectable: modelSelectable } = modelOption
    ? modelLabelOf(modelOption)
    : { label: '', selectable: false }
  const reasoningLabel = reasoningOption
    ? reasoningChoices.find(choice => choice.value === reasoningOption.currentValue)?.name ?? String(reasoningOption.currentValue)
    : ''
  const combinedModelLabel = reasoningOption
    ? `${modelLabel} · ${reasoningLabel}`
    : modelLabel
  const hasAgentMenu = !!onAgentChange && agents.length > 0
  const hasModelMenu = (modelSelectable && !!onModelChange)
    || (reasoningChoices.length > 1 && !!onReasoningChange)
  const nativeModes = activeModeOption
    ? []
    : modeState?.availableModes ?? []
  const modeLabel = activeModeOption
    ? modeChoices.find(choice => choice.value === activeModeOption.currentValue)?.name ?? String(activeModeOption.currentValue)
    : nativeModes.find(mode => mode.id === modeState?.currentModeId)?.name ?? ''
  const hasModeControl = !!activeModeOption || nativeModes.length > 0
  const hasModeMenu = activeModeOption
    ? modeChoices.length > 1 && !!onModeOptionChange
    : nativeModes.length > 1 && !!onModeChange
  const hasReadyAttachment = attachChips?.some(c => c.status === 'ready') ?? false
  const hasLoadingAttachment = attachChips?.some(c => c.status === 'loading') ?? false
  const canSubmit = Boolean(value.trim()) || hasReadyAttachment

  return (
    <div
      data-chat-input
      className={cn(
        'rounded-2xl border border-panel-border bg-panel px-3 pt-2 pb-2.5 shadow-pb-float transition-colors',
        className,
      )}
      onDragOver={(e) => {
        if (!onAddImages || !Array.from(e.dataTransfer.types).includes('Files'))
          return
        e.preventDefault()
        e.dataTransfer.dropEffect = 'copy'
      }}
      onDrop={(e) => {
        if (!onAddImages || e.dataTransfer.files.length === 0)
          return
        e.preventDefault()
        onAddImages(Array.from(e.dataTransfer.files))
      }}
    >
      {onAddImages && (
        <input
          ref={imageInputRef}
          type="file"
          accept="image/*"
          multiple
          className="hidden"
          onChange={(e) => {
            if (e.currentTarget.files?.length)
              onAddImages(Array.from(e.currentTarget.files))
            e.currentTarget.value = ''
          }}
        />
      )}
      {/* 引用 chip 行：选区引文或区域截图缩略，单个可删 */}
      {(attachChips?.length ?? 0) > 0 && (
        <div className="mb-1.5 flex flex-wrap gap-1.5">
          {attachChips!.map(c => (
            <span
              key={c.id}
              className={cn(
                'group flex max-w-50 items-center gap-1.5 rounded-lg border py-1 pr-1 pl-1.5',
                c.status === 'failed'
                  ? 'border-danger/50 bg-danger/10'
                  : 'border-panel-border bg-chipbg',
              )}
              title={c.label}
            >
              {c.status === 'ready' && c.image
                ? (
                    <img
                      src={`data:${c.image.mimeType};base64,${c.image.data}`}
                      alt={c.label}
                      className="size-8 flex-none cursor-zoom-in rounded object-cover"
                      title="点击预览大图"
                      onClick={(e) => {
                        e.stopPropagation()
                        // 全部就绪图片作为浏览集合（多图时 zmage 自带左右箭头与 ←/→ 键切换）
                        const ready = (attachChips ?? []).filter(
                          x => x.status === 'ready' && x.image,
                        )
                        const index = ready.findIndex(x => x.id === c.id)
                        Zmage.browsing({
                          src: `data:${c.image!.mimeType};base64,${c.image!.data}`,
                          alt: c.label,
                          set: ready.map(x => ({
                            src: `data:${x.image!.mimeType};base64,${x.image!.data}`,
                            alt: x.label,
                          })),
                          defaultPage: Math.max(0, index),
                          backdrop: 'rgba(0, 0, 0, 0.85)',
                          zIndex: 200,
                          controller: {
                            color: '#f1f0ee',
                            rotate: true,
                            zoom: true,
                            close: true,
                            download: false,
                          },
                        })
                      }}
                    />
                  )
                : c.status === 'loading'
                  ? (
                      <Loader size={14} className="flex-none animate-spin text-muted" />
                    )
                  : (
                      <ImageOff size={14} className="flex-none text-danger-text" />
                    )}
              <Button
                type="button"
                variant="ghost"
                size="icon-2xs"
                onClick={() => onRemoveChip?.(c.id)}
                className="flex-none text-faint"
                title="移除引用"
              >
                <X />
              </Button>
            </span>
          ))}
        </div>
      )}

      {/* 收件人行：对话对象（agent 身份；细分隔线压底） */}
      <div className="mb-1 flex items-center gap-2 border-b border-hairline px-0.5 pb-1.5">
        <div className="relative">
          <Button
            variant="ghost"
            type="button"
            onClick={() => hasAgentMenu && setSeg(v => (v === 'agent'
              ? null
              : 'agent'))}
            className={cn(
              '-ml-1 flex h-7 items-center gap-1.5 rounded-full px-3',
              hasAgentMenu ? 'cursor-pointer hover:bg-hover' : 'cursor-default',
            )}
            title={cur ? cur.name : agentId}
          >
            {curIcon
              ? <BrandIcon source={curIcon} className="size-4.5 flex-none" />
              : <Bot size={15} className="flex-none text-muted" />}
            <span className="text-[12px] font-semibold text-text">{cur ? cur.name : agentId}</span>
            {hasAgentMenu && <ChevronDown size={12} className="flex-none text-faint" />}
          </Button>
          {seg === 'agent' && hasAgentMenu && (
            <div className={MENU_CLS}>
              {agents.map((a) => {
                const ic = agentIconOf(a.id)
                return (
                  <Button
                    variant="ghost"
                    key={a.id}
                    type="button"
                    onClick={() => {
                      setSeg(null)
                      onAgentChange?.(a.id)
                    }}
                    className={
                      `flex w-full cursor-pointer items-center justify-between gap-2 px-2.5 py-1.5 text-left text-base transition-colors hover:bg-hover ${
                        a.id === agentId
                          ? 'text-text'
                          : 'text-muted'}`
                    }
                  >
                    <span className="flex min-w-0 items-center gap-2 truncate">
                      {ic
                        ? <BrandIcon source={ic} className="size-4 flex-none" />
                        : <Bot size={15} className="flex-none text-muted" />}
                      <span className="truncate">{a.name}</span>
                    </span>
                    {a.id === agentId && <Check size={12} className="flex-none text-accent" />}
                  </Button>
                )
              })}
            </div>
          )}
        </div>
      </div>

      {/* 输入行（field-sizing 随内容长高，46px 起、240px 封顶后窗内滚动） */}
      <Textarea
        ref={textareaRef}
        size="bare"
        className="field-sizing-content max-h-60 min-h-11.5 overflow-y-auto px-0.5 py-1 text-base leading-relaxed"
        rows={1}
        value={value}
        onChange={e => onValueChange(e.target.value)}
        onPaste={(e) => {
          if (!onAddImages)
            return
          const images = Array.from(e.clipboardData.items)
            .filter(item => item.kind === 'file')
            .map(item => item.getAsFile())
            .filter((file): file is File => !!file && file.type.startsWith('image/'))
          if (images.length === 0)
            return
          e.preventDefault()
          onAddImages(images)
        }}
        onKeyDown={(e) => {
          if (isImeComposing(e))
            return
          if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault()
            if (!busy && canSubmit && !hasLoadingAttachment && !disabled)
              onSubmit()
          }
        }}
        disabled={disabled}
        placeholder={placeholder}
      />

      {/* 底行：附件与权限靠左，用量、模型与发送操作靠右。 */}
      <div className="flex items-center justify-between gap-1 pt-1">
        <div className="flex min-w-0 items-center gap-1">
          {onAddImages
            ? (
                <Button
                  variant="ghost"
                  type="button"
                  onClick={() => imageInputRef.current?.click()}
                  disabled={disabled}
                  className="flex size-pane-label flex-none cursor-pointer items-center justify-center rounded-full text-muted transition-colors hover:bg-hover hover:text-text disabled:cursor-not-allowed disabled:opacity-40"
                  title="添加图片"
                  aria-label="添加图片"
                >
                  <Paperclip size={14} />
                </Button>
              )
            : null}
          {!connectionStatus && hasModeControl && (
            <div className="relative">
              <Button
                variant="ghost"
                type="button"
                onClick={() => hasModeMenu && setSeg(v => (v === 'mode'
                  ? null
                  : 'mode'))}
                className={cn(
                  'flex h-6.5 max-w-37.5 cursor-pointer items-center gap-1 rounded-full px-2 text-[12px] text-muted transition-colors hover:bg-hover hover:text-text',
                  !hasModeMenu && 'cursor-default hover:bg-transparent hover:text-muted',
                )}
                title={activeModeOption?.name ?? modeLabel}
                aria-label={`Agent 模式：${modeLabel}`}
              >
                <ShieldAlert size={12} className="flex-none" />
                <span className="min-w-0 truncate">{modeLabel}</span>
                {hasModeMenu && <ChevronDown size={11} className="flex-none text-faint" />}
              </Button>
              {seg === 'mode' && hasModeMenu && (
                <div className={MENU_CLS}>
                  {activeModeOption
                    ? modeChoices.map(choice => (
                        <Button
                          variant="ghost"
                          key={choice.value}
                          type="button"
                          onClick={() => {
                            setSeg(null)
                            logger().info(`[agent-mode] 用户选择 configId=${activeModeOption.id} value=${choice.value}`)
                            onModeOptionChange?.(activeModeOption.id, choice.value)
                          }}
                          className="flex w-full cursor-pointer items-center justify-between gap-2 px-2.5 py-1.5 text-left text-sm transition-colors hover:bg-hover"
                        >
                          <span className="truncate">
                            {choice.group
                              ? `${choice.group} · ${choice.name}`
                              : choice.name}
                          </span>
                          {choice.value === activeModeOption.currentValue && <Check size={12} className="flex-none text-accent" />}
                        </Button>
                      ))
                    : nativeModes.map(mode => (
                        <Button
                          variant="ghost"
                          key={mode.id}
                          type="button"
                          onClick={() => {
                            setSeg(null)
                            logger().info(`[agent-mode] 用户选择 modeId=${mode.id}`)
                            onModeChange?.(mode.id)
                          }}
                          className="flex w-full cursor-pointer items-center justify-between gap-2 px-2.5 py-1.5 text-left text-sm transition-colors hover:bg-hover"
                          title={mode.description}
                        >
                          <span className="truncate">{mode.name}</span>
                          {mode.id === modeState?.currentModeId && <Check size={12} className="flex-none text-accent" />}
                        </Button>
                      ))}
                </div>
              )}
            </div>
          )}
        </div>
        <div className="flex items-center justify-end gap-1">
          {connectionStatus?.kind === 'connecting'
            ? (
                <span className="flex h-6.5 items-center gap-1 text-[12px] text-muted">
                  <Loader size={12} className="animate-spin" />
                  连接中…
                </span>
              )
            : connectionStatus?.kind === 'failed'
              ? (
                  <Button
                    variant="ghost"
                    type="button"
                    size="xs"
                    onClick={onRetryConnection}
                    disabled={!onRetryConnection}
                    className="h-auto max-w-45 truncate px-1.5 py-1 text-danger-text"
                    title={connectionStatus.message}
                  >
                    <RefreshCw />
                    连接失败，重试
                  </Button>
                )
              : (
                  <>
                    {contextUsage && <ContextUsageMeter usage={contextUsage} />}
                    {modelOption && (
                      <div ref={modelMenuRef} className="relative">
                        <Button
                          ref={modelTriggerRef}
                          variant="ghost"
                          type="button"
                          onClick={() => hasModelMenu && setSeg(v => (v === 'model'
                            ? null
                            : 'model'))}
                          className={cn(
                            'flex h-6.5 cursor-pointer items-center gap-1 rounded-full px-2 text-[12px] text-muted transition-colors hover:bg-hover hover:text-text',
                            !hasModelMenu && 'cursor-default hover:bg-transparent hover:text-muted',
                          )}
                          title={combinedModelLabel}
                          aria-haspopup={hasModelMenu
                            ? 'dialog'
                            : undefined}
                          aria-expanded={hasModelMenu
                            ? seg === 'model'
                            : undefined}
                          aria-controls={seg === 'model'
                            ? modelMenuId
                            : undefined}
                        >
                          <span className="min-w-0 truncate">{combinedModelLabel}</span>
                          {hasModelMenu && <ChevronDown size={11} className="flex-none text-faint" />}
                        </Button>
                        {seg === 'model' && hasModelMenu && (
                          <ModelReasoningMenu
                            id={modelMenuId}
                            modelOption={modelOption}
                            modelLabel={modelLabel}
                            reasoningOption={reasoningOption}
                            onModelChange={onModelChange}
                            onReasoningChange={onReasoningChange}
                          />
                        )}
                      </div>
                    )}
                  </>
                )}
          {busy
            ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  onClick={onCancel}
                  className="size-pane-label rounded-full bg-hover text-text hover:bg-active"
                  title="停止"
                >
                  <Square />
                </Button>
              )
            : (
                <Button
                  type="button"
                  size="icon"
                  onClick={onSubmit}
                  disabled={disabled || !canSubmit || hasLoadingAttachment}
                  className="size-pane-label rounded-full"
                  title="发送"
                >
                  <ArrowUp />
                </Button>
              )}
        </div>
      </div>
    </div>
  )
}
