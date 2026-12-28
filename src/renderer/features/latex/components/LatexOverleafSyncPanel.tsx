/**
 * @description Overleaf 项目绑定与双向同步面板。
 * @remarks 面板随左侧栏 常挂载（display 切换显隐），页签未激活时顶栏同步触发与自动同步心跳仍可达；同步流程在本组件内推进，手动轮结果经 toast 反馈，自动轮静默记日志（仅会话过期 toast 一次）。
 */

import { Button } from '@renderer/components/ui/Button'
import ModalShell, { ModalPresence } from '@renderer/components/ui/ModalShell'
import ScrollPane from '@renderer/components/ui/ScrollPane'
import ConfirmDialog from '@renderer/components/widget/ConfirmDialog'
import { DialogFooter } from '@renderer/components/widget/DialogFooter'
import { LatexCompileViewContext, type LatexWorkspaceContextValue } from '@renderer/features/latex/components/LatexDockviewPanels'
import OverleafConflictComparison from '@renderer/features/latex/components/OverleafConflictComparison'
import { OVERLEAF_ACTION_LABELS, OVERLEAF_NOT_CONNECTED_HINT, OVERLEAF_UNBIND_NOTICE } from '@renderer/features/latex/lib/overleafLabels'
import { fetchOverleafAccountStatus, fetchOverleafProjects } from '@renderer/features/latex/lib/overleafQueries'
import { type LatexOverleafSyncPhase } from '@renderer/features/latex/lib/overleafSyncRun'
import { useOverleafAutoSyncSetting } from '@renderer/features/latex/store/overleafAutoSync'
import { cn } from '@renderer/lib/cn'
import { listen } from '@renderer/lib/ipc'
import { logger } from '@renderer/lib/logger'
import { OVERLAY_Z } from '@renderer/styles/overlayZ'
import { canBatchResolveOverleaf, isOverleafSessionExpiredMessage, type OverleafAccountStatus, type OverleafBindingInfo, type OverleafProjectSummary, type OverleafSyncPlan, type OverleafSyncProgress, type OverleafSyncRunSummary } from '@shared/overleaf'
import Overleaf from '@thesvg/react/overleaf'
import {
  AlertCircle,
  ArrowDown,
  ArrowUp,
  Check,
  ChevronDown,
  ChevronRight,
  LoaderCircle,
  Plus,
  RefreshCw,
  Settings2,
  Trash2,
  Unlink,
  X,
} from 'lucide-react'
import { type ReactNode, use, useCallback, useEffect, useId, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import toast from 'react-hot-toast'
import { useStore } from 'zustand'

// 自动同步到期检查的心跳间隔；设置变更经事件到达后最迟一个心跳生效。
const AUTO_SYNC_TICK_MS = 10_000

const SESSION_EXPIRED_TOAST = 'Overleaf 会话已过期，请在设置中重新连接账号'

/**
 * @description 自动轮会话过期只 toast 一次；重连成功后由调用方复位标记。
 * @param toasted 本会话内是否已提示过会话过期。
 */
function toastSessionExpiredOnce(toasted: { current: boolean }): void {
  if (toasted.current)
    return
  toasted.current = true
  toast.error(SESSION_EXPIRED_TOAST)
}

/**
 * @description 同步发起方式。
 */
type SyncRunMode = 'manual' | 'auto'

/**
 * @description 冲突项在确认弹窗中的处理选择。
 */
type ConflictChoice = 'local' | 'remote' | 'merge' | 'skip'

function toExecuteResolutions(resolutions: Record<string, ConflictChoice>) {
  const output: Record<string, Exclude<ConflictChoice, 'skip'>> = {}
  for (const [path, side] of Object.entries(resolutions)) {
    if (side !== 'skip')
      output[path] = side
  }
  return output
}

function SyncConfirmationSurface({ conflictCount, resolvedConflicts, confirmedActions, onConfirm, onCancel, children }: {
  conflictCount: number
  resolvedConflicts: number
  confirmedActions: number
  onConfirm: () => void
  onCancel: () => void
  children: ReactNode
}) {
  const titleId = useId()
  const footer = (
    <DialogFooter
      className="flex-none border-t border-hairline px-4 py-3"
      cancel={{ onClick: onCancel }}
      confirm={{ label: `确认同步（${confirmedActions} 项）`, icon: <RefreshCw aria-hidden />, onClick: onConfirm }}
    />
  )
  return createPortal(
    <ModalShell
      z={OVERLAY_Z.modal}
      onDismiss={onCancel}
      escClose
      ariaLabelledBy={titleId}
      panelClassName="overleaf-sync-dialog-panel flex max-h-[calc(100dvh-3rem)] w-full max-w-6xl flex-col overflow-hidden"
    >
      <header className="flex-none border-b border-hairline px-4 py-3">
        <div className="flex items-center justify-between gap-3">
          <h2 id={titleId} className="text-lg font-semibold text-text">
            {conflictCount > 0
              ? 'Overleaf 同步冲突'
              : 'Overleaf 同步确认'}
          </h2>
          <div className="flex flex-none items-center gap-2.5">
            {conflictCount > 0 && (
              <span className="text-xs text-muted">
                {'已处理 '}
                {resolvedConflicts}
                {' / '}
                {conflictCount}
              </span>
            )}
            <Button type="button" variant="ghost" size="icon-sm" aria-label="关闭" title="关闭" onClick={onCancel}>
              <X aria-hidden />
            </Button>
          </div>
        </div>
      </header>
      <div className="overleaf-sync-dialog-body p-3 text-sm text-muted">{children}</div>
      {footer}
    </ModalShell>,
    document.body,
  )
}

/**
 * @description 同步时间短格式：当天显示「今天 HH:mm:ss」，同年显示「M/D HH:mm」，跨年补年份；完整时间经 title 展示。
 */
function formatRunTime(timestamp: number): string {
  const date = new Date(timestamp)
  const now = new Date()
  const time = `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}:${String(date.getSeconds()).padStart(2, '0')}`
  const sameDay = date.getFullYear() === now.getFullYear()
    && date.getMonth() === now.getMonth()
    && date.getDate() === now.getDate()
  if (sameDay)
    return `今天 ${time}`
  const day = `${date.getMonth() + 1}/${date.getDate()}`
  if (date.getFullYear() === now.getFullYear())
    return `${day} ${time.slice(0, 5)}`
  return `${date.getFullYear()}/${day}`
}

/**
 * @description 同步日志单文件记录的动作图标：失败红叹号优先，其余按动作方向着色，跳过降为灰点。
 */
function FileActionIcon({ action, status }: { action: OverleafSyncRunSummary['files'][number]['action'], status: OverleafSyncRunSummary['files'][number]['status'] }) {
  if (status === 'failed')
    return <AlertCircle size={12} className="flex-none text-danger-text" />
  if (action === 'upload')
    return <ArrowUp size={12} className="flex-none text-primary" />
  if (action === 'download')
    return <ArrowDown size={12} className="flex-none text-green" />
  if (action === 'delete_remote' || action === 'delete_local')
    return <Trash2 size={12} className="flex-none text-danger-text" />
  if (status === 'skipped')
    return <span className="mx-1 size-2 flex-none rounded-full bg-muted/40" />
  return <Check size={12} className="flex-none text-green" />
}

/**
 * @description 一次运行的方向计数：按动作分类统计上传/下载/删除，无此类动作显示「无变更」；跳过与保留只在展开明细中出现。
 */
function RunDirectionCounts({ files }: { files: OverleafSyncRunSummary['files'] }) {
  const count = (actions: OverleafSyncRunSummary['files'][number]['action'][]) =>
    files.filter(file => file.status === 'done' && actions.includes(file.action)).length
  const uploads = count(['upload'])
  const downloads = count(['download'])
  const deletes = count(['delete_remote', 'delete_local'])
  const merges = count(['merge'])
  if (uploads + downloads + deletes + merges === 0)
    return <span className="text-faint">无变更</span>
  return (
    <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-text">
      {merges > 0 && <span>{`合并 ${merges}`}</span>}
      {uploads > 0
        ? (
            <span className="flex items-center gap-1">
              <ArrowUp size={12} className="text-primary" />
              {uploads}
            </span>
          )
        : null}
      {downloads > 0
        ? (
            <span className="flex items-center gap-1">
              <ArrowDown size={12} className="text-green" />
              {downloads}
            </span>
          )
        : null}
      {deletes > 0
        ? (
            <span className="flex items-center gap-1">
              <Trash2 size={12} className="text-danger-text" />
              {deletes}
            </span>
          )
        : null}
    </span>
  )
}

/**
 * @description 同步时间线按时间展开单次同步的文件明细。
 */
function RunRow({ run, isFirst, isLast, recover, busy }: {
  run: OverleafSyncRunSummary
  isFirst: boolean
  isLast: boolean
  recover: () => void
  busy: boolean
}) {
  const [expanded, setExpanded] = useState(false)
  const failedCount = run.files.filter(file => file.status === 'failed').length
  return (
    <div className="relative">
      <span
        className={cn(
          'absolute inset-y-0 left-1.5 w-px bg-hairline',
          isFirst && 'top-4',
          isLast && 'bottom-auto h-4',
          isFirst && isLast && 'hidden',
        )}
      />
      <span
        className={cn(
          'absolute top-2.75 left-1.5 size-2.5 -translate-x-1/2 rounded-full',
          run.status === 'success'
            ? 'bg-green'
            : 'bg-danger',
        )}
      />
      <button
        type="button"
        aria-expanded={expanded}
        className="group grid min-h-8 w-full grid-cols-[minmax(0,1fr)_16px] items-start gap-x-1 rounded-md py-2 pl-5 text-left text-xs leading-4 text-muted hover:bg-panel-soft"
        onClick={() => setExpanded(value => !value)}
      >
        <span className="flex min-w-0 flex-wrap items-center justify-between gap-x-2 gap-y-1">
          <span className="tabular-nums" title={new Date(run.startedAt).toLocaleString()}>
            {formatRunTime(run.startedAt)}
          </span>
          <span className="flex min-w-0 flex-wrap items-center gap-2">
            <RunDirectionCounts files={run.files} />
            {failedCount > 0
              ? <span className="flex-none text-danger-text">{`${failedCount} 项失败`}</span>
              : run.error
                ? <span className="truncate">{run.error}</span>
                : null}
          </span>
        </span>
        <span className="flex h-4 items-center justify-center text-faint">
          {expanded
            ? <ChevronDown size={13} />
            : <ChevronRight size={13} />}
        </span>
      </button>
      {expanded
        ? (
            <div className="pb-2 pl-5 text-xs">
              {run.hasHistory && (
                <Button type="button" size="xs" variant="ghost" className="mb-1 h-auto max-w-full px-0 py-1 whitespace-normal text-accent" disabled={busy} onClick={recover}>
                  恢复副本到新目录
                </Button>
              )}
              {run.files.length === 0
                ? (
                    <div className="py-0.5 wrap-anywhere">{run.error ?? '无文件变更。'}</div>
                  )
                : (
                    <div className="flex flex-col gap-y-0.5">
                      {run.files.map(file => (
                        <div key={`${file.path}:${file.action}`} className="grid grid-cols-[14px_auto_minmax(0,1fr)] items-center gap-x-1.5 py-1">
                          <span>
                            <FileActionIcon action={file.action} status={file.status} />
                          </span>
                          <span className="text-muted">{OVERLEAF_ACTION_LABELS[file.action]}</span>
                          <span className="flex min-w-0 flex-col items-start">
                            <span className="max-w-full truncate text-text" title={file.path}>{file.path}</span>
                            {file.detail
                              ? <span className="max-w-full truncate text-danger-text" title={file.detail}>{file.detail}</span>
                              : null}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
            </div>
          )
        : null}
    </div>
  )
}

/**
 * @description Overleaf 同步面板主体。
 */
export default function LatexOverleafSyncPanel({
  paperId,
  workspaceRoot,
  getDirtyFilePaths,
  persistDirtyDocuments,
  syncRunStore,
  onLocalChanged,
  onOpenPanel,
  onOpenSettings,
}: {
  paperId: LatexWorkspaceContextValue['paperId']
  workspaceRoot: LatexWorkspaceContextValue['workspaceRoot']
  getDirtyFilePaths: LatexWorkspaceContextValue['getDirtyFilePaths']
  persistDirtyDocuments: LatexWorkspaceContextValue['persistDirtyDocuments']
  syncRunStore: LatexWorkspaceContextValue['overleafSyncRunStore']
  onLocalChanged: LatexWorkspaceContextValue['reconcileDocuments']
  onOpenPanel: LatexWorkspaceContextValue['onOpenOverleafPanel']
  onOpenSettings: LatexWorkspaceContextValue['onOpenSettings']
}) {
  const [account, setAccount] = useState<OverleafAccountStatus | null>(null)
  const [binding, setBinding] = useState<OverleafBindingInfo | null>(null)
  const [logs, setLogs] = useState<OverleafSyncRunSummary[]>([])
  const [recovering, setRecovering] = useState(false)
  const recoverCopies = async (runId: number) => {
    if (recovering)
      return
    setRecovering(true)
    try {
      const output = await window.api.latexOverleafRecoverCopies(paperId, workspaceRoot, runId)
      if (output)
        toast.success(`已恢复到 ${output}，当前工作区未改动`)
    }
    catch (error) {
      toast.error(`恢复副本失败：${String(error)}`)
    }
    finally {
      setRecovering(false)
    }
  }
  const phase = useStore(syncRunStore, state => state.phase)
  const pending = useStore(syncRunStore, state => state.pending)
  const [projects, setProjects] = useState<OverleafProjectSummary[] | null>(null)
  const [projectsLoading, setProjectsLoading] = useState(false)
  const [newProjectName, setNewProjectName] = useState('')
  const [plan, setPlan] = useState<OverleafSyncPlan | null>(null)
  const [resolutions, setResolutions] = useState<Record<string, ConflictChoice>>({})
  const [approvedDeletes, setApprovedDeletes] = useState<Set<string>>(() => new Set())
  const [unbindPromptOpen, setUnbindPromptOpen] = useState(false)
  const [progress, setProgress] = useState<Pick<OverleafSyncProgress, 'phase' | 'current' | 'done' | 'total'> | null>(null)
  const autoSync = useOverleafAutoSyncSetting()
  // 自动轮上次发起时刻；挂载即起算，满一个间隔才首轮同步。
  const lastAutoRunRef = useRef(0)
  const retryAtRef = useRef(0)
  const retriedRef = useRef(false)
  const scheduleRetry = useCallback((message: string) => {
    if (!retriedRef.current && /timeout|timed out|fetch failed|network|ECONNRESET|ETIMEDOUT|超时|网络|\b50[234]\b/i.test(message)) {
      retriedRef.current = true
      retryAtRef.current = Date.now() + 30_000
    }
  }, [])
  // 自动轮会话过期只 toast 一次，重连成功（任一轮计划或执行成功）后复位。
  const autoExpiredToastedRef = useRef(false)
  const compileViewStore = use(LatexCompileViewContext)
  const runToken = useStore(syncRunStore, state => state.runToken)

  useEffect(() => {
    lastAutoRunRef.current = Date.now()
  }, [])

  const updatePhase = useCallback((next: LatexOverleafSyncPhase) => {
    syncRunStore.setState({ phase: next, progress: '' })
  }, [syncRunStore])

  const refreshAccount = useCallback(async (): Promise<OverleafAccountStatus> => {
    const status = await fetchOverleafAccountStatus()
    setAccount(status)
    return status
  }, [])

  const refreshBinding = useCallback(async (): Promise<OverleafBindingInfo> => {
    const current = await window.api.latexOverleafBindingGet(paperId, workspaceRoot)
    setBinding(current)
    return current
  }, [paperId, workspaceRoot])

  const refreshAll = useCallback(async () => {
    const [, , runList] = await Promise.all([
      refreshAccount(),
      refreshBinding(),
      window.api.latexOverleafLogList(paperId, workspaceRoot),
    ])
    setLogs(runList)
  }, [
    paperId,
    refreshAccount,
    refreshBinding,
    workspaceRoot,
  ])

  useEffect(() => {
    void refreshAll().catch((e: unknown) => toast.error(`同步状态读取失败：${String((e as Error)?.message ?? e)}`))
  }, [refreshAll])

  useEffect(() => {
    const handleFocus = () => {
      void refreshAll().catch((e: unknown) => toast.error(`同步状态读取失败：${String((e as Error)?.message ?? e)}`))
    }
    window.addEventListener('focus', handleFocus)
    return () => window.removeEventListener('focus', handleFocus)
  }, [refreshAll])

  // 主进程同步进度事件：驱动执行阶段的进度显示
  useEffect(() => {
    return listen('latex-overleaf-progress', (e) => {
      const payload = e.payload
      if (payload.paperId !== paperId || payload.workspaceRoot !== workspaceRoot)
        return
      setProgress(payload)
      if (payload.phase === 'executing' && payload.total)
        syncRunStore.setState({ progress: `${payload.done ?? 0}/${payload.total}` })
    })
  }, [paperId, workspaceRoot, syncRunStore])

  const loadProjects = useCallback(async () => {
    setProjectsLoading(true)
    try {
      const status = await refreshAccount()
      if (!status.connected) {
        setProjects(null)
        return
      }
      setProjects(await fetchOverleafProjects())
    }
    catch (e) {
      toast.error(`项目列表读取失败：${String((e as Error)?.message ?? e)}`)
    }
    finally {
      setProjectsLoading(false)
    }
  }, [refreshAccount])

  const executePlan = useCallback(async (confirmedPlan: OverleafSyncPlan, deletes: string[], conflictResolutions: ReturnType<typeof toExecuteResolutions>, mode: SyncRunMode = 'manual') => {
    setPlan(null)
    updatePhase('executing')
    const auto = mode === 'auto'
    try {
      const result = await window.api.latexOverleafSyncExecute(paperId, workspaceRoot, {
        planId: confirmedPlan.planId,
        resolutions: conflictResolutions,
        approvedDeletes: deletes,
        dirtyPaths: getDirtyFilePaths(),
      })
      if ('paused' in result) {
        syncRunStore.setState({ outcome: result.paused })
        return
      }
      const sessionExpired = result.failed.some(failure => isOverleafSessionExpiredMessage(failure.detail))
      if (auto && !sessionExpired)
        scheduleRetry(result.failed.map(file => file.detail).join('\n'))
      syncRunStore.setState({
        pending: result.skipped,
        outcome: sessionExpired
          ? 'expired'
          : result.status === 'success'
            ? 'current'
            : 'failed',
      })
      if (result.status === 'success') {
        autoExpiredToastedRef.current = false
        if (!auto) {
          if (result.skipped)
            toast(`已同步 ${result.changed} 项，跳过 ${result.skipped} 项`)
          else
            toast.success(`已同步 ${result.changed} 项变更`)
        }
      }
      else if (sessionExpired) {
        if (auto)
          toastSessionExpiredOnce(autoExpiredToastedRef)
        else
          toast.error(SESSION_EXPIRED_TOAST)
      }
      else if (!auto) {
        toast.error(`同步完成但 ${result.failed.length} 个文件失败`)
      }
      if (result.localChanged)
        void onLocalChanged()
    }
    catch (e) {
      syncRunStore.setState({
        outcome: isOverleafSessionExpiredMessage((e as Error)?.message)
          ? 'expired'
          : 'failed',
      })
      if (auto) {
        scheduleRetry(String(e))
        if (isOverleafSessionExpiredMessage((e as Error)?.message))
          toastSessionExpiredOnce(autoExpiredToastedRef)
      }
      else {
        toast.error(`同步失败：${String((e as Error)?.message ?? e)}`)
      }
    }
    finally {
      updatePhase('idle')
      setProgress(null)
      void refreshAll()
    }
  }, [
    paperId,
    workspaceRoot,
    refreshAll,
    onLocalChanged,
    scheduleRetry,
    getDirtyFilePaths,
    syncRunStore,
    updatePhase,
  ])

  const runSync = useCallback(async (mode: SyncRunMode): Promise<void> => {
    const auto = mode === 'auto'
    if (syncRunStore.getState().phase !== 'idle')
      return
    updatePhase('checking')
    if (!auto) {
      retryAtRef.current = 0
      retriedRef.current = false
    }
    setProgress(null)
    const [accountResult, bindingResult] = await Promise.allSettled([
      refreshAccount(),
      refreshBinding(),
    ])
    if (accountResult.status === 'rejected') {
      syncRunStore.setState({ outcome: 'failed' })
      if (!auto)
        toast.error(`账号状态读取失败：${String((accountResult.reason as Error)?.message ?? accountResult.reason)}`)
      updatePhase('idle')
      return
    }
    if (bindingResult.status === 'rejected') {
      syncRunStore.setState({ outcome: 'failed' })
      if (!auto)
        toast.error(`绑定状态读取失败：${String((bindingResult.reason as Error)?.message ?? bindingResult.reason)}`)
      updatePhase('idle')
      return
    }
    if (!bindingResult.value.bound) {
      syncRunStore.setState({ pending: 0, outcome: 'none', edited: false })
      if (!auto) {
        onOpenPanel()
        if (accountResult.value.connected && projects === null && !projectsLoading)
          void loadProjects()
      }
      updatePhase('idle')
      return
    }
    if (!accountResult.value.connected) {
      syncRunStore.setState({ outcome: 'expired' })
      if (!auto)
        toast.error('请先在「设置 → LaTeX」连接 Overleaf 账号')
      updatePhase('idle')
      return
    }
    updatePhase('planning')
    let nextPlan: OverleafSyncPlan
    try {
      if (!auto && !(await persistDirtyDocuments()))
        throw new Error('仍有文件未保存，请保存后重试')
      syncRunStore.setState({ edited: false })
      const result = await window.api.latexOverleafSyncPlan(paperId, workspaceRoot, getDirtyFilePaths(), auto)
      if ('paused' in result) {
        syncRunStore.setState({ outcome: result.paused })
        updatePhase('idle')
        return
      }
      nextPlan = result
      autoExpiredToastedRef.current = false
    }
    catch (e) {
      syncRunStore.setState({
        outcome: isOverleafSessionExpiredMessage((e as Error)?.message)
          ? 'expired'
          : 'failed',
      })
      if (auto) {
        scheduleRetry(String(e))
        if (isOverleafSessionExpiredMessage((e as Error)?.message))
          toastSessionExpiredOnce(autoExpiredToastedRef)
      }
      else {
        toast.error(`同步计划失败：${String((e as Error)?.message ?? e)}`)
      }
      void refreshAll().catch((error: unknown) => logger().error('同步状态更新失败', error))
      updatePhase('idle')
      return
    }
    const awaiting = nextPlan.deleteRemote.length + nextPlan.deleteLocal.length + nextPlan.conflicts.length
    syncRunStore.setState({
      pending: awaiting + nextPlan.skipped.length,
      outcome: nextPlan.upToDate
        ? 'current'
        : 'none',
    })
    if (nextPlan.upToDate || (auto && !nextPlan.uploads.length && !nextPlan.downloads.length && !nextPlan.merges.length)) {
      if (!auto) {
        if (syncRunStore.getState().edited)
          toast('检查期间有新修改，等待下一次同步')
        else if (nextPlan.skipped.length)
          toast(`跳过 ${nextPlan.skipped.length} 个未保存文件，其余文件已是最新`)
        else
          toast.success('两侧内容一致，已是最新')
      }
      updatePhase('idle')
      void refreshAll()
      return
    }
    if (auto || !awaiting) {
      await executePlan(nextPlan, [], {}, mode)
      return
    }
    setPlan(nextPlan)
    setResolutions({})
    // 删除必须单独确认，批量选择冲突版本不能连带删除其他文件。
    setApprovedDeletes(new Set())
    updatePhase('confirm')
  }, [
    projects,
    projectsLoading,
    loadProjects,
    onOpenPanel,
    paperId,
    workspaceRoot,
    refreshAccount,
    refreshBinding,
    getDirtyFilePaths,
    persistDirtyDocuments,
    scheduleRetry,
    refreshAll,
    executePlan,
    updatePhase,
    syncRunStore,
  ])

  // 顶栏同步按钮触发：递增 runToken 即发起一轮手动同步；经 ref 取最新闭包，副作用只挂在 runToken 上。
  // handledToken 防止工作区重挂载时把旧 token 当成本轮触发。
  const runSyncRef = useRef(runSync)
  runSyncRef.current = runSync
  useEffect(() => {
    if (runToken > syncRunStore.getState().handledToken) {
      syncRunStore.setState({ handledToken: runToken })
      void runSyncRef.current('manual')
    }
  }, [runToken, syncRunStore])

  // 自动同步心跳：到点发起一轮自动同步；确认弹窗挂起、解绑确认中、执行中或编译中时本轮跳过（等下一心跳）。
  useEffect(() => {
    if (!autoSync.enabled || unbindPromptOpen)
      return
    const timer = setInterval(() => {
      if (syncRunStore.getState().phase !== 'idle')
        return
      if (compileViewStore?.getState().compileState === 'compiling')
        return
      const retry = retryAtRef.current > 0 && Date.now() >= retryAtRef.current
      if (!retry && Date.now() - lastAutoRunRef.current < autoSync.minutes * 60_000)
        return
      retryAtRef.current = 0
      retriedRef.current = retry
      lastAutoRunRef.current = Date.now()
      void runSyncRef.current('auto')
    }, AUTO_SYNC_TICK_MS)
    return () => clearInterval(timer)
  }, [
    autoSync.enabled,
    autoSync.minutes,
    compileViewStore,
    syncRunStore,
    unbindPromptOpen,
  ])

  const bindProject = useCallback(async (project: OverleafProjectSummary) => {
    try {
      await window.api.latexOverleafBind(paperId, workspaceRoot, project.id, project.name)
      toast.success(`已绑定「${project.name}」`)
    }
    catch (e) {
      toast.error(`绑定失败：${String((e as Error)?.message ?? e)}`)
      return
    }
    void refreshAll()
  }, [paperId, workspaceRoot, refreshAll])

  const createAndBind = useCallback(async () => {
    const name = newProjectName.trim()
    if (!name) {
      toast.error('项目名不能为空')
      return
    }
    try {
      const created = await window.api.latexOverleafProjectCreate(name)
      await window.api.latexOverleafBind(paperId, workspaceRoot, created.id, created.name)
      toast.success(`已创建并绑定「${created.name}」`)
      setNewProjectName('')
    }
    catch (e) {
      toast.error(`创建失败：${String((e as Error)?.message ?? e)}`)
      return
    }
    void refreshAll()
  }, [
    newProjectName,
    paperId,
    workspaceRoot,
    refreshAll,
  ])

  const unbind = useCallback(async () => {
    try {
      await window.api.latexOverleafUnbind(paperId, workspaceRoot)
      syncRunStore.setState({ pending: 0, outcome: 'none', edited: false })
      toast.success('已解除绑定')
    }
    catch (e) {
      toast.error(`解除绑定失败：${String((e as Error)?.message ?? e)}`)
      return
    }
    setPlan(null)
    void refreshAll()
  }, [
    paperId,
    workspaceRoot,
    refreshAll,
    syncRunStore,
  ])

  const busy = phase !== 'idle'
  const cancelPlan = () => {
    if (plan) {
      void window.api.latexOverleafPlanDiscard(paperId, workspaceRoot, plan.planId)
        .catch((error: unknown) => logger().error('释放 Overleaf 同步计划失败', error))
    }
    setPlan(null)
    updatePhase('idle')
  }
  const triggerSync = () => {
    syncRunStore.setState(state => ({ runToken: state.runToken + 1 }))
  }
  const confirmedActions = plan
    ? plan.uploads.length
    + plan.downloads.length
    + plan.merges.length
    + [...approvedDeletes].length
    + Object.values(resolutions).filter(side => side !== 'skip').length
    : 0
  const resolvedConflicts = plan
    ? plan.conflicts.filter(conflict => resolutions[conflict.path] !== undefined).length
    : 0

  return (
    <ScrollPane className="min-h-0 flex-1 text-xs text-muted" viewportClassName="px-3 py-2 [&>div]:block! [&>div]:@container">
      {account === null
        ? (
            <div className="flex items-center gap-1.5 rounded-md border border-hairline p-2">
              <LoaderCircle size={13} className="animate-spin" />
              正在读取 Overleaf 账号状态…
            </div>
          )
        : !account.connected
            ? (
                <div className="flex items-center justify-between gap-2 rounded-md border border-accent/40 p-2">
                  <span>{OVERLEAF_NOT_CONNECTED_HINT}</span>
                  <Button type="button" size="sm" onClick={onOpenSettings}>
                    <Settings2 />
                    前往设置
                  </Button>
                </div>
              )
            : null}

      {/* 绑定区 */}
      {binding === null
        ? (
            <div className="mt-2 rounded-md border p-2">
              <div className="flex items-center gap-1.5">
                <LoaderCircle size={13} className="animate-spin" />
                读取绑定状态…
              </div>
            </div>
          )
        : binding.bound
          ? (
              <div className="mt-2 grid grid-cols-[16px_minmax(0,1fr)_auto_auto] items-center gap-1 rounded-md bg-panel-soft p-2 @max-[210px]:grid-cols-[16px_minmax(0,1fr)_auto]">
                <Overleaf aria-hidden="true" className="size-4 flex-none" />
                <div className="flex min-w-0 flex-col gap-0.5 @max-[210px]:col-span-2">
                  <span className="truncate text-sm font-semibold text-text" title={binding.projectName}>{binding.projectName}</span>
                  {binding.lastSyncedAt
                    ? (
                        <span
                          className="truncate text-xs text-faint"
                          title={`上次同步 ${new Date(binding.lastSyncedAt).toLocaleString()}`}
                        >
                          {`上次同步 ${formatRunTime(binding.lastSyncedAt)}`}
                        </span>
                      )
                    : null}
                </div>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  className="ml-auto text-faint @max-[210px]:col-start-2"
                  aria-label="立即同步"
                  title="立即同步"
                  disabled={busy || !account?.connected}
                  onClick={triggerSync}
                >
                  {busy
                    ? <LoaderCircle className="animate-spin" />
                    : <RefreshCw />}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  className="text-faint hover:text-danger-text"
                  aria-label="解绑"
                  title="解绑"
                  disabled={busy}
                  onClick={() => setUnbindPromptOpen(true)}
                >
                  <Unlink />
                </Button>
              </div>
            )
          : (
              <div className={cn('mt-2 rounded-md border p-2', account?.connected && 'border-accent/40')}>
                <div className="flex flex-col gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="flex-none">绑定 Overleaf 项目：</span>
                    <Button type="button" variant="ghost" size="sm" disabled={busy || projectsLoading || !account?.connected} onClick={() => void loadProjects()}>
                      {projectsLoading
                        ? <LoaderCircle className="animate-spin" />
                        : <RefreshCw />}
                      载入项目列表
                    </Button>
                  </div>
                  {projects !== null
                    ? (
                        <ScrollPane className="max-h-40 rounded-md border border-hairline" viewportClassName="max-h-40 [&>div]:block!">
                          {projects.length === 0
                            ? <div className="px-2 py-1.5">账号下暂无项目。</div>
                            : projects.map(project => (
                                <button
                                  key={project.id}
                                  type="button"
                                  className="flex w-full items-center gap-2 px-2 py-1.5 text-left text-xs text-muted hover:bg-panel-soft"
                                  onClick={() => void bindProject(project)}
                                >
                                  <span className="truncate text-text">{project.name}</span>
                                  <span className="ml-auto flex-none text-muted/70">
                                    {project.lastUpdated
                                      ? new Date(project.lastUpdated).toLocaleDateString()
                                      : ''}
                                  </span>
                                </button>
                              ))}
                        </ScrollPane>
                      )
                    : null}
                  <div className="flex items-center gap-2">
                    <input
                      value={newProjectName}
                      onChange={(e) => {
                        setNewProjectName(e.target.value)
                      }}
                      placeholder="或新建 Overleaf 项目并绑定"
                      className="h-7 min-w-0 flex-1 rounded-md border border-hairline bg-panel px-2 text-xs text-text outline-none placeholder:text-muted/60 focus:border-accent"
                    />
                    <Button type="button" variant="ghost" size="sm" disabled={busy || !account?.connected} onClick={() => void createAndBind()}>
                      <Plus />
                      新建
                    </Button>
                  </div>
                </div>
              </div>
            )}

      {/* 计划确认区 */}
      <ModalPresence>
        {phase === 'confirm' && plan
          ? (
              <SyncConfirmationSurface
                conflictCount={plan.conflicts.length}
                resolvedConflicts={resolvedConflicts}
                confirmedActions={confirmedActions}
                onConfirm={() => { void executePlan(plan, [...approvedDeletes], toExecuteResolutions(resolutions)) }}
                onCancel={cancelPlan}
              >
                <OverleafConflictComparison
                  key={plan.planId}
                  paperId={paperId}
                  workspaceRoot={workspaceRoot}
                  plan={plan}
                  resolutions={resolutions}
                  onResolveAll={(side) => {
                    const choices = plan.conflicts
                      .filter(item => side === 'skip' || canBatchResolveOverleaf(item))
                      .map(item => [item.path, side] as const)
                    setResolutions(current => ({
                      ...current,
                      ...Object.fromEntries(choices),
                    }))
                  }}
                  approvedDeletes={approvedDeletes}
                  onResolve={(path, side) => {
                    setResolutions((current) => {
                      if (side)
                        return { ...current, [path]: side }
                      const next = { ...current }
                      delete next[path]
                      return next
                    })
                  }}
                  onApproveDelete={(path, approved) => {
                    setApprovedDeletes((current) => {
                      const next = new Set(current)
                      if (approved)
                        next.add(path)
                      else next.delete(path)
                      return next
                    })
                  }}
                />
              </SyncConfirmationSurface>
            )
          : null}
      </ModalPresence>

      {/* 解绑确认区：工作区容器的布局包含会裁切页内 fixed 弹窗，挂到 body */}
      {createPortal(
        <ModalPresence>
          {unbindPromptOpen && binding?.bound
            ? (
                <ConfirmDialog
                  title="解除 Overleaf 绑定？"
                  confirmText="解除绑定"
                  onCancel={() => setUnbindPromptOpen(false)}
                  onConfirm={() => {
                    setUnbindPromptOpen(false)
                    void unbind()
                  }}
                >
                  <p className="mt-3 text-sm break-all text-muted">
                    「
                    {binding.projectName}
                    」
                    {OVERLEAF_UNBIND_NOTICE}
                  </p>
                </ConfirmDialog>
              )
            : null}
        </ModalPresence>,
        document.body,
      )}

      {/* 进度区 */}
      {phase === 'checking' || phase === 'executing' || phase === 'planning'
        ? (
            <div className="mt-2 flex items-center gap-2 rounded-md border border-hairline p-2" role="status">
              <LoaderCircle size={13} className="animate-spin text-accent" />
              {phase === 'checking'
                ? '正在检查 Overleaf 账号和绑定…'
                : phase === 'planning'
                  ? '正在对比两侧差异…'
                  : progress?.total
                    ? (
                        <span className="truncate">
                          正在同步
                          {' '}
                          {progress.current ?? ''}
                          （
                          {progress.done ?? 0}
                          /
                          {progress.total}
                          ）
                        </span>
                      )
                    : <span>正在同步…</span>}
            </div>
          )
        : null}

      {/* 日志区 */}
      {!busy && pending > 0 && binding?.bound && (
        <Button type="button" variant="ghost" size="sm" onClick={triggerSync}>
          {pending}
          {' 个文件待同步，点击检查'}
        </Button>
      )}
      <div className="mt-2">
        <div className="flex items-center gap-2">
          <span className="font-semibold text-text">同步日志</span>
          {logs[0]?.status === 'error' && binding?.bound && (
            <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={triggerSync}>重新检查并同步</Button>
          )}
          {logs.length > 0
            ? <span className="text-faint">{logs.length}</span>
            : null}
          <Button type="button" variant="ghost" size="icon-xs" aria-label="刷新同步日志" title="刷新同步日志" disabled={busy} className="ml-auto" onClick={() => void refreshAll()}>
            <RefreshCw />
          </Button>
        </div>
        <div className="mt-1 flex flex-col">
          {logs.length === 0
            ? <div className="px-1 text-xs text-faint">暂无同步记录。</div>
            : logs.map((run, index) => (
                <RunRow
                  key={run.id}
                  run={run}
                  busy={busy || recovering}
                  recover={() => { void recoverCopies(run.id) }}
                  isFirst={index === 0}
                  isLast={index === logs.length - 1}
                />
              ))}
        </div>
      </div>
    </ScrollPane>
  )
}
