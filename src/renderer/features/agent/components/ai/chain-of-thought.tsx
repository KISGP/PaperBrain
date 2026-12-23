/**
 * @description shadcn AI Elements Chain of Thought 模式（本地适配）：一轮问答的「思考 + 工具调用」过程块。
 * 结构 = Trace 组合：摘要行（TraceCollapsible）展开为步骤（TraceLine），running 态摘要 shimmer；
 * 折叠状态 undefined = 跟随 running（上游 Trace 契约）；含搜索卡片的宿主以 keepOpen 保持展开。
 * 边界：radix 变体无上游 Base-UI 的 keepMounted（摘要收起即卸载步骤，步骤内展开态随重挂复位）。
 */

import { CodeBlock, CodeBlockContent } from '@renderer/components/widget/CodeBlock'
import { normalizeMathDelimiters, streamdownLayoutClassName, streamdownPlugins } from '@renderer/features/agent/components/ai/streamdownShared'
import {
  Trace,
  TraceCollapsible,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
  TraceIcon,
  TraceLine,
  TraceTitle,
} from '@renderer/features/agent/components/ai/trace'
import { type AgentMsg } from '@renderer/features/agent/store'
import { cn } from '@renderer/lib/cn'
import { Brain, CheckCircle2, Loader, Wrench, XCircle } from 'lucide-react'
import { memo, useState } from 'react'
import { Streamdown } from 'streamdown'

/**
 * @description 工具行状态档（store 标签 `${title} 完成|失败|进行中` 的逆向解析）。
 */
export type ToolStatus = 'running' | 'done' | 'error'

/**
 * @description 把工具行文案拆成标题与状态。
 */
export function toolInfo(text: string): { title: string, status: ToolStatus } {
  if (text.endsWith(' 进行中')) {
    return {
      title: text.slice(0, -4),
      status: 'running',
    }
  }
  if (text.endsWith(' 完成')) {
    return {
      title: text.slice(0, -3),
      status: 'done',
    }
  }
  if (text.endsWith(' 失败')) {
    return {
      title: text.slice(0, -3),
      status: 'error',
    }
  }
  return { title: text, status: 'done' }
}

function StatusIcon({ status }: { status?: 'running' | 'error' }) {
  if (status === 'running')
    return <Loader size={13} className="animate-spin" />
  return status === 'error'
    ? <XCircle size={13} className="text-danger-text" />
    : <CheckCircle2 size={13} className="text-green" />
}

/** 思考步骤：标题行 + 折叠体（Streamdown 渲染思考流），结束显示耗时。 */
const ThoughtStep = memo(({ msg, running }: { msg: AgentMsg, running: boolean }) => {
  const [open, setOpen] = useState<boolean | undefined>(undefined)
  const line = (
    <TraceLine status={running ? 'running' : undefined}>
      <TraceIcon>
        <Brain size={12} className={cn(running && 'animate-pulse')} />
      </TraceIcon>
      <TraceTitle>
        {running
          ? '思考中…'
          : msg.dur != null
            ? `思考了 ${Math.max(1, Math.round(msg.dur / 1000))} 秒`
            : '思考'}
      </TraceTitle>
    </TraceLine>
  )
  if (!msg.text)
    return line
  return (
    <TraceCollapsible open={open ?? running} onOpenChange={setOpen}>
      <TraceCollapsibleTrigger>{line}</TraceCollapsibleTrigger>
      <TraceCollapsibleContent className="ml-1.5 border-l border-chipborder py-1 pl-3">
        <div className="max-h-72 overflow-y-auto text-sm leading-relaxed">
          <Streamdown className={streamdownLayoutClassName} plugins={streamdownPlugins}>
            {normalizeMathDelimiters(msg.text)}
          </Streamdown>
        </div>
      </TraceCollapsibleContent>
    </TraceCollapsible>
  )
})

/** 工具步骤：TraceLine（状态图标 + Wrench）+ 折叠体（输出块 / 宿主自定义体如搜索卡片）。 */
const ToolStep = memo(({
  msg,
  renderToolBody,
}: {
  msg: AgentMsg
  running: boolean
  renderToolBody?: (m: AgentMsg) => React.ReactNode
}) => {
  const info = toolInfo(msg.text)
  const status: 'running' | 'error' | undefined
    = info.status === 'running'
      ? 'running'
      : info.status === 'error'
        ? 'error'
        : undefined
  const [open, setOpen] = useState<boolean | undefined>(undefined)
  const [previousStatus, setPreviousStatus] = useState(status)
  if (status !== previousStatus) {
    setPreviousStatus(status)
    if (status === 'running')
      setOpen(true)
  }

  const body = renderToolBody?.(msg)
  const output = msg.output?.length
    ? (
        <div className="flex flex-col gap-1.5 py-1">
          {msg.output.map((b) => {
            const key = b.type === 'image'
              ? `${b.mimeType}:${b.data.length}:${b.data.slice(0, 32)}`
              : b.text
            return b.type === 'image'
              ? (
                  <img
                    key={key}
                    src={`data:${b.mimeType};base64,${b.data}`}
                    alt=""
                    className="max-h-96 w-auto max-w-full rounded-md border border-hairline"
                  />
                )
              : (
                  <CodeBlock key={key} size="sm">
                    <CodeBlockContent wrap className="max-h-64">
                      {b.text}
                    </CodeBlockContent>
                  </CodeBlock>
                )
          })}
        </div>
      )
    : null
  const hasBody = !!output || (body != null && body !== false)

  const line = (
    <TraceLine status={status}>
      <TraceIcon>
        <StatusIcon status={status} />
      </TraceIcon>
      <TraceIcon>
        <Wrench size={12} className="text-faint" />
      </TraceIcon>
      <TraceTitle>{info.title}</TraceTitle>
    </TraceLine>
  )
  if (!hasBody)
    return line
  return (
    <TraceCollapsible open={open ?? status === 'running'} onOpenChange={setOpen}>
      <TraceCollapsibleTrigger>{line}</TraceCollapsibleTrigger>
      <TraceCollapsibleContent className="ml-1.5 border-l border-chipborder py-1 pl-3">
        {body}
        {output}
      </TraceCollapsibleContent>
    </TraceCollapsible>
  )
})

/**
 * @description 生成等待行：首事件到达前的忙碌占位（shimmer 标题，复用 Trace 运行态样式）。
 */
export function GeneratingLine({ text = '正在生成…' }: { text?: string }) {
  return (
    <Trace className="self-stretch py-0.5">
      <TraceLine status="running">
        <TraceIcon>
          <Loader size={13} className="animate-spin" />
        </TraceIcon>
        <TraceTitle className="text-[12px]">{text}</TraceTitle>
      </TraceLine>
    </Trace>
  )
}

export interface ChainOfThoughtProps {
  /** 本轮的思考/工具消息（连续段，由宿主聚合传入） */
  items: AgentMsg[]
  /** 该过程块是否为生成中的活跃轮（会话 busy 且是最后一段） */
  active: boolean
  /** 宿主自定义步骤体（如 search_papers 的题录卡片）；返回 null/undefined 视为无自定义体 */
  renderToolBody?: (m: AgentMsg) => React.ReactNode
  /** 含必须常驻可见的步骤体（搜索卡片入库操作）时锁定展开 */
  keepOpen?: boolean
}

/**
 * @description 过程块模式组件（面板与全局聊天页共用）：摘要行折叠 + 步骤列表。
 * @remarks 折叠状态 undefined = 跟随活跃轮；keepOpen 时锁定展开（卡片入库依赖常驻可见）。
 */
export function ChainOfThought({ items, active, renderToolBody, keepOpen = false }: ChainOfThoughtProps) {
  const [open, setOpen] = useState<boolean | undefined>(undefined)
  const [previousState, setPreviousState] = useState({ active, keepOpen })
  if (previousState.active !== active || previousState.keepOpen !== keepOpen) {
    setPreviousState({ active, keepOpen })
    setOpen(keepOpen || active)
  }

  const thoughts = items.reduce((n, m) => n + (m.role === 'thought'
    ? 1
    : 0), 0)
  const tools = items.reduce((n, m) => n + (m.role === 'tool'
    ? 1
    : 0), 0)
  const failed = items.some(m => m.role === 'tool' && toolInfo(m.text).status === 'error')
  const status: 'running' | 'error' | undefined = active
    ? 'running'
    : failed ? 'error' : undefined

  return (
    <Trace className="self-stretch text-[12px] leading-relaxed">
      <TraceCollapsible open={open ?? active} onOpenChange={setOpen}>
        <TraceCollapsibleTrigger>
          <TraceLine status={status}>
            <TraceIcon>
              <StatusIcon status={status} />
            </TraceIcon>
            <TraceTitle>
              {active
                ? '正在执行…'
                : `执行 ${thoughts} 次思考 · 调用 ${tools} 次工具${failed ? '（有失败）' : ''}`}
            </TraceTitle>
          </TraceLine>
        </TraceCollapsibleTrigger>
        <TraceCollapsibleContent>
          <Trace className="ml-1.5 flex flex-col gap-1 border-l border-chipborder pt-1.5 pb-1 pl-3.5">
            {items.map((m, i) =>
              m.role === 'thought'
                ? (
                    <ThoughtStep key={m.id} msg={m} running={active} />
                  )
                : (
                    <ToolStep key={m.id} msg={m} running={active && i === items.length - 1} renderToolBody={renderToolBody} />
                  ),
            )}
          </Trace>
        </TraceCollapsibleContent>
      </TraceCollapsible>
    </Trace>
  )
}
