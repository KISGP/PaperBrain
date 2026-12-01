import type { ReactNode } from 'react'
import type { AgentPreset } from '../../agent/lib/presets'
import { AGENT_TOOL_GROUPS } from '@shared/agent/toolGroups'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  ChevronDown,
  CircleAlert,
  CircleCheck,
  FolderOpen,
  Plus,
  RefreshCw,
  RotateCcw,
  Trash2,
} from 'lucide-react'
// 启用态存 settings.agentConfig（settings 自由键值段，缺省视为启用）；
// 默认 agent = 第一个启用的（阅读窗批注面板按此消费）。
import { useCallback, useMemo, useRef, useState } from 'react'
import toast from 'react-hot-toast'
import { useApp } from '@/app/hooks/useApp'
import { Button } from '@/components/ui/Button'
import SectionCard from '@/components/ui/SectionCard'
import Switch from '@/components/ui/Switch'
import { agentIconOf } from '@/lib/agentIcons'
import { cn } from '@/lib/cn'
// 设置页 Agent 面板：agent 清单（探测状态 / 启用开关 / 测试连接），诊断细节收进展开详情。
import { saveSetting } from '@/lib/settings'
import { presetsOf } from '../../agent/lib/presets'
import { GroupCaption } from '../ui'

type SettingsRecord = Record<string, unknown>
interface TestResult {
  ok: boolean
  elapsedMs: number
  engineVersion?: string
  error?: string
}
interface VerifyResult {
  ok: boolean
  enginePath?: string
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
 * @description 预置消息编辑行输入样式：融入软底块，无描边。
 */
const PRESET_FIELD_CLS
  = 'border-0 bg-transparent px-0 text-text outline-none placeholder:text-faint'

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
  const [verifyErrors, setVerifyErrors] = useState<Record<string, string>>({})
  const [rechecking, setRechecking] = useState(false)
  const [openIds, setOpenIds] = useState<Record<string, boolean>>({})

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
      }).then(() => {
        void qc.invalidateQueries({
          queryKey: ['config'],
        })
      })
    },
    [settings, qc],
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
      }).then(() => {
        void qc.invalidateQueries({
          queryKey: ['config'],
        })
      })
      setVerifyErrors(m => ({ ...m, [id]: '' }))
      void qc.invalidateQueries({
        queryKey: ['config'],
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

  /** 选目录 → 落库前验证：验证通过直接保存，失败行内报错不落库 */
  const pickEngineDir = useCallback(
    async (id: string) => {
      setVerifyErrors(m => ({ ...m, [id]: '' }))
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
      const r = await window.api
        .agentVerifyEngineDir(picked.filePaths[0], id)
        .catch((e): VerifyResult => ({
          ok: false,
          error: String((e as Error)?.message ?? e),
        }))
      if (!r.ok) {
        setVerifyErrors(m => ({ ...m, [id]: r.error ?? '所选目录不可用' }))
        return
      }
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
        void qc.invalidateQueries({
          queryKey: ['config'],
        })
        // 广播给已打开的聊天面板即时刷新预置消息
        window.api.emit('agent-presets-changed')
      })
    },
    [qc],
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
      }).then(() => {
        void qc.invalidateQueries({
          queryKey: ['config'],
        })
      })
    },
    [toolGroupsConf, qc],
  )

  const rows = agents.data ?? []

  return (
    <div className="flex flex-col gap-2">
      <GroupCaption
        action={(
          <Button
            variant="ghost"
            type="button"
            className="flex h-7 cursor-pointer items-center rounded-md border-0 bg-transparent px-2 text-sm text-muted hover:bg-hover hover:text-text"
            onClick={() => void recheck()}
            aria-label="重新探测引擎"
          >
            <RefreshCw size={13} className={cn(rechecking && 'animate-spin')} />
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
          const verifyError = verifyErrors[a.id] ?? null
          const engineDir = engineDirOf(settings, a.id)
          const supportsManualEngineDir = Boolean(a.engineDirHint)

          // 行内只报开关表达不了的异常态：启停由开关本身呈现，可用/未检测到不在名字后重复
          const status = a.broken
            ? { text: '已安装但无法运行', cls: 'text-danger-text' }
            : null

          return (
            <div key={a.id} className="py-3">
              <div className="flex items-center gap-2.5">
                <Button
                  variant="ghost"
                  type="button"
                  aria-expanded={open}
                  onClick={() => toggleOpen(a.id)}
                  className="flex min-w-0 flex-1 cursor-pointer justify-start items-center gap-2.5 border-0 bg-transparent p-0 text-left hover:bg-transparent"
                >
                  {(() => {
                    const icon = agentIconOf(a.id)
                    return icon
                      ? (
                          <img
                            src={icon}
                            alt=""
                            aria-hidden
                            className={cn(
                              'h-4 w-4 flex-none',
                              !a.available && 'opacity-50',
                            )}
                          />
                        )
                      : null
                  })()}
                  <span
                    className={cn(
                      'flex-none text-md',
                      a.available ? 'text-text' : 'text-faint',
                    )}
                  >
                    {a.name}
                  </span>
                  {status
                    ? (
                        <span
                          className={cn('min-w-0 truncate text-sm', status.cls)}
                        >
                          {status.text}
                        </span>
                      )
                    : null}
                </Button>
                <div className="flex flex-none items-center gap-2">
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
                      size={15}
                      className={cn(
                        'transition-transform duration-150',
                        open && 'rotate-180',
                      )}
                    />
                  </Button>
                </div>
              </div>

              {open && (
                <div className="mt-2 rounded-md bg-panel-soft px-3 pb-2 pt-2.5 text-sm leading-[1.7] text-muted">
                  <div className="grid grid-cols-[4.5rem_minmax(0,1fr)] items-center gap-x-3 gap-y-2">
                    {a.engineVersion
                      ? (
                          <>
                            <span className="text-faint">引擎版本</span>
                            <span className="min-w-0 text-text">
                              {a.engineVersion}
                            </span>
                          </>
                        )
                      : null}
                    {supportsManualEngineDir || a.enginePath
                      ? (
                          <>
                            <span className="text-faint">引擎路径</span>
                            <div className="flex min-w-0 items-center gap-1">
                              <span
                                className={cn(
                                  'min-w-0 truncate',
                                  a.enginePath ? 'text-text' : 'text-danger-text',
                                )}
                                title={a.enginePath ?? engineDir ?? undefined}
                              >
                                {a.enginePath
                                  ?? (engineDir ? '手动目录下未找到引擎' : '—')}
                              </span>
                              {supportsManualEngineDir
                                ? (
                                    <div className="ml-auto flex flex-none items-center">
                                      {engineDir
                                        ? (
                                            <IconBtn
                                              title="恢复自动探测"
                                              onClick={() => void saveEngineDir(a.id, null)}
                                            >
                                              <RotateCcw size={13} />
                                            </IconBtn>
                                          )
                                        : null}
                                      <IconBtn
                                        title="选择引擎目录"
                                        onClick={() => void pickEngineDir(a.id)}
                                      >
                                        <FolderOpen size={14} />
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
                            <span className="text-faint">目录提示</span>
                            <span className="min-w-0 break-words text-muted">
                              {a.engineDirHint}
                            </span>
                          </>
                        )
                      : null}
                    {verifyError
                      ? (
                          <>
                            <span />
                            <span className="flex items-start gap-1 text-danger-text">
                              <CircleAlert
                                size={12}
                                className="mt-[3px] flex-none"
                              />
                              {verifyError}
                            </span>
                          </>
                        )
                      : null}
                    {!a.available
                      ? (
                          <>
                            <span className="text-faint">原因</span>
                            <span className="min-w-0 break-words text-danger-text">
                              {a.reason ?? '未检测到'}
                            </span>
                          </>
                        )
                      : a.broken
                        ? (
                            <>
                              <span className="text-faint">问题</span>
                              <span className="flex items-start gap-1 text-danger-text">
                                <CircleAlert
                                  size={12}
                                  className="mt-[3px] flex-none"
                                />
                                引擎文件存在，但 --version 无输出
                              </span>
                            </>
                          )
                        : null}
                  </div>

                  {a.available || testResult
                    ? (
                        <div className="mt-2 border-t border-hairline pt-2">
                          <div className="flex items-center gap-2">
                            {a.available && (
                              <Button
                                variant="outline"
                                type="button"
                                className="h-6 flex-none cursor-pointer rounded-md border border-panel-border bg-panel px-2 text-sm text-text hover:bg-hover disabled:cursor-default disabled:opacity-40"
                                disabled={!!testing[a.id]}
                                onClick={() => void runTest(a.id)}
                              >
                                {testing[a.id] ? '测试中…' : '测试连接'}
                              </Button>
                            )}
                            {testResult?.ok
                              ? (
                                  <span className="flex items-center gap-1 text-muted">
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
                                <div className="mt-1.5 flex items-start gap-1 text-danger-text">
                                  <CircleAlert
                                    size={12}
                                    className="mt-[3px] flex-none"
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
          <div className="py-4 text-base text-faint">检测中…</div>
        )}
        {agents.isError && (
          <div className="py-4 text-base text-danger-text">
            检测失败，可点「重新检测」重试。
          </div>
        )}
        {!agents.isLoading && !agents.isError && rows.length === 0 && (
          <div className="py-4 text-base text-faint">未检测到任何 Agent。</div>
        )}
      </SectionCard>

      {/* MCP 工具扩展：PaperBrain 工具面按组启停（settings.agentToolGroups；注入发生在会话建立，仅对新会话生效） */}
      <GroupCaption>MCP 工具扩展</GroupCaption>
      <SectionCard>
        {AGENT_TOOL_GROUPS.map((g) => {
          const enabled = toolGroupsConf?.[g.id]?.enabled !== false
          return (
            <div key={g.id} className="flex items-center gap-2.5 py-3">
              <div className="min-w-0 flex-1">
                <div className="text-md text-text">{g.label}</div>
                <div className="mt-0.5 text-sm leading-snug text-muted">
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
            className="flex h-7 flex-none cursor-pointer items-center gap-1.5 rounded-md border-0 bg-transparent px-1 text-sm text-muted hover:bg-hover hover:text-text"
            onClick={() => savePresets([
              ...presetEntries,
              {
                key: `new-${nextPresetKeyRef.current++}`,
                preset: { title: '', text: '' },
              },
            ])}
          >
            <Plus size={13} />
            添加
          </Button>
        )}
      >
        预置消息
      </GroupCaption>
      <SectionCard>
        {presetEntries.length === 0
          ? (
              <div className="py-4 text-base text-faint">
                暂无预置消息，聊天面板空会话时不再显示快捷指令。
              </div>
            )
          : (
              presetEntries.map(({ key, preset: p }, i) => (
                <div
                  key={key}
                  className="mb-2 rounded-lg bg-panel-soft px-3 py-2 last:mb-0"
                >
                  <div className="flex items-center gap-2">
                    <span
                      className="w-4 flex-none text-right text-sm text-faint"
                      aria-hidden
                    >
                      {i + 1}
                    </span>
                    <input
                      value={p.title}
                      placeholder="标题（聊天面板按钮上显示）"
                      onChange={e => editPreset(i, { title: e.target.value })}
                      onBlur={() => savePresets(presetEntries)}
                      className={cn(
                        PRESET_FIELD_CLS,
                        ' min-w-0 flex-1 text-md font-semibold',
                      )}
                    />
                    <IconBtn
                      title="删除这条预置消息"
                      onClick={() => savePresets(presetEntries.filter((_, j) => j !== i))}
                    >
                      <Trash2 size={13} />
                    </IconBtn>
                  </div>
                  <textarea
                    value={p.text}
                    placeholder="发送给 agent 的完整指令"
                    rows={3}
                    onChange={e => editPreset(i, { text: e.target.value })}
                    onBlur={() => savePresets(presetEntries)}
                    className={cn(
                      PRESET_FIELD_CLS,
                      ' mt-1.5 w-full resize-y text-base leading-[1.65]',
                    )}
                  />
                </div>
              ))
            )}
      </SectionCard>
    </div>
  )
}
