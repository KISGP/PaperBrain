/**
 * @description 设置页 Agent 面板：agent 清单（探测状态 / 启用开关 / 测试连接），诊断细节收进展开详情。
 * 启用态存 settings.agentConfig（settings 自由键值段，缺省视为启用）；
 * 默认 agent = 第一个启用的（阅读窗批注面板按此消费）。
 */

import { useApp } from '@renderer/app/hooks/useApp'
import BrandIcon from '@renderer/components/ui/BrandIcon'
import { Button } from '@renderer/components/ui/Button'
import { Input } from '@renderer/components/ui/Input'
import SectionCard from '@renderer/components/ui/SectionCard'
import Switch from '@renderer/components/ui/Switch'
import { Textarea } from '@renderer/components/ui/Textarea'
import { agentIconOf } from '@renderer/features/agent/lib/agentIcons'
import { type AgentPreset, presetsOf } from '@renderer/features/agent/lib/presets'
import { GroupCaption } from '@renderer/features/settings/ui'
import { cn } from '@renderer/lib/cn'
import { saveSetting } from '@renderer/lib/settings'
import { index as skin } from '@renderer/themes/parts/settings'
import { agentSystemPromptOf, DEFAULT_AGENT_SYSTEM_PROMPT, isAgentSystemPrompt } from '@shared/agent/systemPrompt'
import { AGENT_TOOL_GROUPS, toolGroupEnabledOf } from '@shared/agent/toolGroups'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  ChevronDown,
  CircleAlert,
  CircleCheck,
  FolderOpen,
  PlugZap,
  Plus,
  RefreshCw,
  RotateCcw,
  Trash2,
} from 'lucide-react'
import { type ReactNode, useCallback, useMemo, useRef, useState } from 'react'
import toast from 'react-hot-toast'

type SettingsRecord = Record<string, unknown>
interface TestResult {
  ok: boolean
  elapsedMs: number
  engineVersion?: string
  error?: string
}
/**
 * @description agent 清单条目（与主进程 AgentService 的 AgentInfo 同形）。
 */
interface AgentRowInfo {
  id: string
  name: string
  available: boolean
  enabled: boolean
  /** 引擎文件在但 --version 跑不出（装了却跑不起来；仅 deep 探测判定） */
  broken?: boolean
  source?: string
  reason?: string
  engineVersion?: string
  // 探测命中的引擎入口完整路径。
  enginePath?: string
  // 手动选择引擎目录时展示的目录与入口说明。
  engineDirHint?: string
}

/**
 * @description 读 agentConfig 启用态（缺省 = 启用）。
 */
function enabledOf(settings: SettingsRecord | undefined, id: string): boolean {
  const conf = settings?.agentConfig as
    Record<string, { enabled?: boolean }> | undefined
  return conf?.[id]?.enabled !== false
}

/**
 * @description 读 agentConfig 手动引擎目录（缺省 = 自动探测）。
 */
function engineDirOf(
  settings: SettingsRecord | undefined,
  id: string,
): string | null {
  const conf = settings?.agentConfig as
    Record<string, { engineDir?: string }> | undefined
  const dir = conf?.[id]?.engineDir
  return dir && dir.trim()
    ? dir.trim()
    : null
}

/**
 * @description 详情区图标按钮：引擎目录的选择与恢复自动探测。
 */
function IconBtn({
  title,
  onClick,
  children,
}: {
  title: string
  onClick: () => void
  children: ReactNode
}) {
  return (
    <Button
      type="button"
      title={title}
      aria-label={title}
      onClick={onClick}
      variant="ghost"
      size="icon-xs"
    >
      {children}
    </Button>
  )
}

export default function AgentSettingsPanel() {
  const { settings } = useApp()
  const qc = useQueryClient()
  // agent 清单：deep 探测（实跑引擎 --version 判定「装了但坏」，设置页诊断语义；阅读窗面板走快探）
  const agents = useQuery<AgentRowInfo[]>({
    queryKey: ['agent-list-deep'],
    queryFn: () => window.api.agentList(true),
  })
  const [testing, setTesting] = useState<Record<string, boolean>>({})
  const [results, setResults] = useState<Record<string, TestResult>>({})
  const [rechecking, setRechecking] = useState(false)
  const [openIds, setOpenIds] = useState<Record<string, boolean>>({})
  const [systemPromptDraft, setSystemPromptDraft] = useState<string | null>(null)
  const [savingSystemPrompt, setSavingSystemPrompt] = useState(false)
  const savedSystemPrompt = agentSystemPromptOf(settings.agentSystemPrompt)
  const systemPrompt = systemPromptDraft ?? savedSystemPrompt

  const saveSystemPrompt = async (value: string) => {
    if (savingSystemPrompt || !isAgentSystemPrompt(value))
      return
    const next = agentSystemPromptOf(value)
    if (next === savedSystemPrompt) {
      setSystemPromptDraft(null)
      return
    }
    setSystemPromptDraft(next)
    setSavingSystemPrompt(true)
    try {
      if (await saveSetting({ agentSystemPrompt: next }))
        setSystemPromptDraft(null)
    }
    finally {
      setSavingSystemPrompt(false)
    }
  }

  const toggleOpen = useCallback((id: string) => {
    setOpenIds(m => ({ ...m, [id]: !m[id] }))
  }, [])

  const saveEnabled = useCallback(
    (id: string, enabled: boolean) => {
      const cur
        = (settings.agentConfig as
          Record<string, { enabled?: boolean }> | undefined) ?? {}
      void saveSetting({
        agentConfig: {
          ...cur,
          [id]: { ...cur[id], enabled },
        },
      })
    },
    [settings],
  )

  /** 手动引擎目录落库（null = 清除恢复自动探测）；目录先经主进程布局匹配与可运行性验证 */
  const saveEngineDir = useCallback(
    (id: string, dir: string | null) => {
      const cur
        = (settings.agentConfig as
          Record<string, { engineDir?: string }> | undefined) ?? {}
      void saveSetting({
        agentConfig: {
          ...cur,
          [id]: { ...cur[id], engineDir: dir ?? undefined },
        },
      })
      // 引擎目录变了，强制重探并覆盖本机缓存
      void qc.fetchQuery({
        queryKey: ['agent-list-deep'],
        queryFn: () =>
          window.api.agentList(true, true) as Promise<AgentRowInfo[]>,
        staleTime: 0,
      })
    },
    [settings, qc],
  )

  /** 选择目录并保存；目录是否包含可用引擎由清单探测展示结果。 */
  const pickEngineDir = useCallback(
    async (id: string) => {
      let picked: { canceled: boolean, filePaths: string[] }
      try {
        picked = (await window.api.agentPickEngineDir())
      }
      catch (e) {
        toast.error(`打开目录选择失败：${String((e as Error)?.message ?? e)}`)
        return
      }
      if (picked.canceled || !picked.filePaths[0])
        return
      saveEngineDir(id, picked.filePaths[0])
    },
    [saveEngineDir],
  )

  const runTest = useCallback(
    async (id: string) => {
      if (testing[id])
        return
      setTesting(m => ({ ...m, [id]: true }))
      setResults((m) => {
        const next = { ...m }
        delete next[id]
        return next
      })
      try {
        const r = (await window.api.agentTest(id))
        setResults(m => ({ ...m, [id]: r }))
        // 版本串缓存在主进程内存，测试成功后刷新清单让详情里的版本号上屏
        if (r.ok)
          void agents.refetch()
      }
      catch {
        setResults(m => ({
          ...m,
          [id]: { ok: false, elapsedMs: 0, error: '测试请求失败' },
        }))
      }
      finally {
        setTesting(m => ({ ...m, [id]: false }))
      }
    },
    [agents, testing],
  )

  const recheck = useCallback(async () => {
    setRechecking(true)
    try {
      await qc.fetchQuery({
        queryKey: ['agent-list-deep'],
        queryFn: () =>
          window.api.agentList(true, true) as Promise<AgentRowInfo[]>,
        staleTime: 0,
      })
    }
    catch (e) {
      toast.error(`重新探测失败：${String((e as Error)?.message ?? e)}`)
    }
    finally {
      setRechecking(false)
    }
  }, [qc])

  /* 预置消息：编辑走本地草稿（settings 只在失焦/增删时落库），未自定义时显示内置默认 */
  const [draftPresets, setDraftPresets] = useState<Array<{
    key: string
    preset: AgentPreset
  }> | null>(null)
  const nextPresetKeyRef = useRef(0)
  const initialPresetEntries = useMemo(() => {
    const occurrences = new Map<string, number>()
    return presetsOf(settings.agentPresets).map((preset) => {
      const identity = JSON.stringify([preset.title, preset.text])
      const occurrence = occurrences.get(identity) ?? 0
      occurrences.set(identity, occurrence + 1)
      return {
        key: JSON.stringify([identity, occurrence]),
        preset,
      }
    })
  }, [settings.agentPresets])
  const presetEntries = draftPresets ?? initialPresetEntries
  const savePresets = useCallback(
    (next: typeof presetEntries) => {
      setDraftPresets(next)
      void saveSetting({
        agentPresets: next.map(entry => entry.preset),
      }).then(() => {
        // 广播给已打开的聊天面板即时刷新预置消息
        window.api.emit('agent-presets-changed')
      })
    },
    [],
  )
  const editPreset = useCallback(
    (i: number, patch: Partial<AgentPreset>) => {
      setDraftPresets(cur =>
        (cur ?? presetEntries).map((p, j) =>
          j === i
            ? {
                ...p,
                preset: {
                  ...p.preset,
                  ...patch,
                },
              }
            : p,
        ),
      )
    },
    [presetEntries],
  )

  /** MCP 工具分组启停落库（settings.agentToolGroups，缺项 = 启用；仅对新建立的会话生效） */
  const toolGroupsConf = settings.agentToolGroups as
    Record<string, { enabled?: boolean }> | undefined
  const saveToolGroup = useCallback(
    (id: string, enabled: boolean) => {
      const cur = toolGroupsConf ?? {}
      void saveSetting({
        agentToolGroups: {
          ...cur,
          [id]: { ...cur[id], enabled },
        },
      })
    },
    [toolGroupsConf],
  )

  const rows = agents.data ?? []

  return (
    <div className={cn('flex flex-col', skin.container)}>
      <GroupCaption
        action={(
          <Button
            variant="ghost"
            type="button"
            size="icon-sm"
            aria-label="重新探测引擎"
            title="重新探测引擎"
            onClick={() => void recheck()}
          >
            <RefreshCw className={cn(rechecking && skin.RefreshCw)} />
          </Button>
        )}
      >
        引擎
      </GroupCaption>

      <SectionCard>
        {rows.map((a) => {
          const enabled = enabledOf(settings, a.id)
          const open = !!openIds[a.id]
          const testResult = results[a.id] ?? null
          const engineDir = engineDirOf(settings, a.id)
          const supportsManualEngineDir = Boolean(a.engineDirHint)

          // 行内只报开关表达不了的异常态：启停由开关本身呈现，可用/未检测到不在名字后重复
          const status = a.broken
            ? { text: '已安装但无法运行', cls: skin.cls }
            : null

          return (
            <div key={a.id} className={skin.container2}>
              <div className={cn('flex items-center', skin.container3)}>
                <Button
                  variant="ghost"
                  type="button"
                  aria-expanded={open}
                  onClick={() => toggleOpen(a.id)}
                  className={cn('min-w-0 flex-1 justify-start text-left', skin.action)}
                >
                  {(() => {
                    const icon = agentIconOf(a.id)
                    return icon
                      ? <BrandIcon source={icon} className={cn('flex-none', skin.BrandIcon, !a.available && skin.BrandIcon2)} />
                      : null
                  })()}
                  <span
                    className={cn(
                      'flex-none',
                      skin.label,
                      a.available ? skin.label2 : skin.hint,
                    )}
                  >
                    {a.name}
                  </span>
                  {status
                    ? (
                        <span
                          className={cn('min-w-0', skin.label3, status.cls)}
                        >
                          {status.text}
                        </span>
                      )
                    : null}
                </Button>
                <div className={cn('flex flex-none items-center', skin.container)}>
                  {a.available && (
                    <Switch
                      checked={enabled}
                      label={`${a.name} 启用`}
                      onChange={() => saveEnabled(a.id, !enabled)}
                    />
                  )}
                  <Button
                    type="button"
                    aria-expanded={open}
                    aria-label={`${a.name} 详情`}
                    onClick={() => toggleOpen(a.id)}
                    variant="ghost"
                    size="icon-sm"
                    className="flex-none"
                  >
                    <ChevronDown
                      className={cn(
                        skin.ChevronDown,
                        open && skin.ChevronDown2,
                      )}
                    />
                  </Button>
                </div>
              </div>

              {open && (
                <div className={cn('select-text', skin.pb2)}>
                  <div className={cn('grid grid-cols-[4.5rem_minmax(0,1fr)] items-center', skin.container4)}>
                    {a.engineVersion
                      ? (
                          <>
                            <span className={skin.hint}>引擎版本</span>
                            <span className={cn('min-w-0', skin.label2)}>
                              {a.engineVersion}
                            </span>
                          </>
                        )
                      : null}
                    {supportsManualEngineDir || a.enginePath
                      ? (
                          <>
                            <span className={skin.hint}>引擎路径</span>
                            <div className={cn('flex min-w-0 items-center', skin.container5)}>
                              <span
                                className={cn(
                                  'min-w-0',
                                  skin.label4,
                                  a.enginePath ? skin.label2 : skin.spanTextDangerText,
                                )}
                                title={engineDir ?? a.enginePath ?? undefined}
                              >
                                {engineDir ?? a.enginePath
                                  ?? ''}
                              </span>
                              {supportsManualEngineDir
                                ? (
                                    <div className={cn('flex flex-none items-center', skin.container6)}>
                                      {engineDir
                                        ? (
                                            <IconBtn
                                              title="恢复自动探测"
                                              onClick={() => void saveEngineDir(a.id, null)}
                                            >
                                              <RotateCcw />
                                            </IconBtn>
                                          )
                                        : null}
                                      <IconBtn
                                        title="选择引擎目录"
                                        onClick={() => void pickEngineDir(a.id)}
                                      >
                                        <FolderOpen />
                                      </IconBtn>
                                    </div>
                                  )
                                : null}
                            </div>
                          </>
                        )
                      : null}
                    {a.engineDirHint
                      ? (
                          <>
                            <span className={skin.hint}>目录提示</span>
                            <span className={cn('min-w-0 wrap-break-word', skin.secondary2)}>
                              {a.engineDirHint}
                            </span>
                          </>
                        )
                      : null}
                    {!a.available
                      ? (
                          <>
                            <span className={skin.hint}>原因</span>
                            <span className={cn('min-w-0 wrap-break-word', skin.spanTextDangerText)}>
                              {a.reason ?? '未检测到'}
                            </span>
                          </>
                        )
                      : a.broken
                        ? (
                            <>
                              <span className={skin.hint}>问题</span>
                              <span className={cn('flex items-start', skin.spanTextDangerText2)}>
                                <CircleAlert
                                  size={12}
                                  className={cn('flex-none', skin.CircleAlert)}
                                />
                                引擎文件存在，但 --version 无输出
                              </span>
                            </>
                          )
                        : null}
                  </div>

                  {a.available || testResult
                    ? (
                        <div className={skin.divBorderT}>
                          <div className={cn('flex items-center', skin.container)}>
                            {a.available && (
                              <Button
                                variant="ghost"
                                type="button"
                                size="sm"
                                className={cn('h-6', skin.action2)}
                                disabled={!!testing[a.id]}
                                onClick={() => void runTest(a.id)}
                              >
                                <PlugZap />
                                {testing[a.id] ? '测试中…' : '测试连接'}
                              </Button>
                            )}
                            {testResult?.ok
                              ? (
                                  <span className={cn('flex items-center', skin.secondary3)}>
                                    <CircleCheck size={12} className="flex-none" />
                                    连接成功 ·
                                    {' '}
                                    {testResult.elapsedMs}
                                    ms
                                  </span>
                                )
                              : null}
                          </div>
                          {testResult && !testResult.ok
                            ? (
                                <div className={cn('flex items-start', skin.divTextDangerText)}>
                                  <CircleAlert
                                    size={12}
                                    className={cn('flex-none', skin.CircleAlert)}
                                  />
                                  连接失败：
                                  {testResult.error ?? '未知原因'}
                                </div>
                              )
                            : null}
                        </div>
                      )
                    : null}
                </div>
              )}
            </div>
          )
        })}
        {agents.isLoading && (
          <div className={skin.hint2}>检测中…</div>
        )}
        {agents.isError && (
          <div className={skin.divTextDangerText2}>
            检测失败，可点「重新检测」重试。
          </div>
        )}
        {!agents.isLoading && !agents.isError && rows.length === 0 && (
          <div className={skin.hint2}>未检测到任何 Agent。</div>
        )}
      </SectionCard>

      <GroupCaption
        action={(
          <span className={cn('flex items-center', skin.label5)}>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              title="恢复默认"
              aria-label="恢复默认系统提示词"
              disabled={savingSystemPrompt || (systemPrompt === DEFAULT_AGENT_SYSTEM_PROMPT && savedSystemPrompt === DEFAULT_AGENT_SYSTEM_PROMPT)}
              onClick={() => void saveSystemPrompt(DEFAULT_AGENT_SYSTEM_PROMPT)}
            >
              <RotateCcw />
            </Button>
            {(systemPrompt.trim() !== savedSystemPrompt || savingSystemPrompt) && (
              <Button
                type="button"
                size="xs"
                disabled={savingSystemPrompt || !isAgentSystemPrompt(systemPrompt)}
                onClick={() => void saveSystemPrompt(systemPrompt)}
              >
                {savingSystemPrompt ? '保存中…' : '保存'}
              </Button>
            )}
          </span>
        )}
      >
        系统提示词
      </GroupCaption>
      <SectionCard>
        <Textarea
          size="bare"
          aria-label="Agent 系统提示词"
          value={systemPrompt}
          rows={5}
          spellCheck={false}
          disabled={savingSystemPrompt}
          onChange={e => setSystemPromptDraft(e.target.value)}
          className={cn('field-sizing-content max-h-96 min-h-36 resize-none', skin.Textarea)}
        />
      </SectionCard>

      {/* MCP 工具扩展：PaperBrain 工具面按组启停（settings.agentToolGroups；注入发生在会话建立，仅对新会话生效） */}
      <GroupCaption>MCP 工具扩展</GroupCaption>
      <SectionCard>
        {AGENT_TOOL_GROUPS.map((g) => {
          const enabled = toolGroupEnabledOf(toolGroupsConf, g.id)
          return (
            <div key={g.id} className={cn('flex items-center', skin.container7)}>
              <div className="min-w-0 flex-1">
                <div className={skin.container8}>{g.label}</div>
                <div className={skin.secondary4}>
                  {g.description}
                </div>
              </div>
              <Switch
                checked={enabled}
                label={`${g.label} 工具启用`}
                onChange={() => saveToolGroup(g.id, !enabled)}
              />
            </div>
          )
        })}
      </SectionCard>

      {/* 预置消息：空会话时聊天面板输入区上方的快捷指令（settings.agentPresets；未自定义 = 内置默认「自动批注本篇」） */}
      <GroupCaption
        action={(
          <Button
            variant="ghost"
            type="button"
            size="sm"
            className={skin.action3}
            onClick={() => savePresets([
              ...presetEntries,
              {
                key: `new-${nextPresetKeyRef.current++}`,
                preset: { title: '', text: '' },
              },
            ])}
          >
            <Plus />
          </Button>
        )}
      >
        预置消息
      </GroupCaption>
      <SectionCard>
        {presetEntries.length === 0
          ? (
              <div className={skin.hint2}>
                暂无预置消息，聊天面板空会话时不再显示快捷指令。
              </div>
            )
          : (
              presetEntries.map(({ key, preset: p }, i) => (
                <div
                  key={key}
                  className={skin.container9}
                >
                  <div className={cn('flex items-center', skin.container)}>
                    <span
                      className={cn('w-4 flex-none text-right', skin.hint3)}
                      aria-hidden
                    >
                      {i + 1}
                    </span>
                    <Input
                      size="prop"
                      value={p.title}
                      placeholder="标题（聊天面板按钮上显示）"
                      onChange={e => editPreset(i, { title: e.target.value })}
                      onBlur={() => savePresets(presetEntries)}
                      className={cn('min-w-0 flex-1', skin.Input)}
                    />
                    <IconBtn
                      title="删除这条预置消息"
                      onClick={() => savePresets(presetEntries.filter((_, j) => j !== i))}
                    >
                      <Trash2 />
                    </IconBtn>
                  </div>
                  <Textarea
                    size="prop"
                    value={p.text}
                    placeholder="发送给 agent 的完整指令"
                    rows={3}
                    onChange={e => editPreset(i, { text: e.target.value })}
                    onBlur={() => savePresets(presetEntries)}
                    className={cn('resize-y', skin.Textarea2)}
                  />
                </div>
              ))
            )}
      </SectionCard>
    </div>
  )
}
