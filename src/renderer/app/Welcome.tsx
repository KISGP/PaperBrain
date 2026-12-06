import type { ThemeSchemeRef } from '@shared/lib/themeSchemes'
import type { ThemeSetting, WelcomeStatus } from '@shared/types'
import { normalizeThemeSchemeRef, THEME_SCHEMES } from '@shared/lib/themeSchemes'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, ArrowLeftRight, Bookmark, Check, Database, FolderOpen, LogOut, Minus, Play, Plus, RefreshCw, Square, Wrench, X } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import ModalShell from '@/components/ui/ModalShell'
import Segmented from '@/components/ui/Segmented'
import { DialogFooter } from '@/components/widget/DialogFooter'
import { cn } from '@/lib/cn'
import { broadcastUiFontSize, normalizeUiFontSize, UI_FONT_SIZES } from '@/lib/fonts'
import { logger } from '@/lib/logger'
import { saveSetting } from '@/lib/settings'
import { broadcastUiTheme, broadcastUiThemeScheme, normalizeTheme, THEME_OPTIONS } from '@/lib/theme'
import { OVERLAY_Z } from '@/styles/overlayZ'

type WelcomeFlow = 'choose' | 'first-open' | 'first-create' | 'recovery' | 'appearance'

type WelcomeEntry = 'boot' | 'settings'

interface WelcomeProps {
  // 入口场景：boot=启动引导（独立全屏页）；settings=设置页换库（弹窗内、完成后重启）
  entry: WelcomeEntry
  // boot：切回主界面；settings：关闭弹窗
  onStarted: () => void
}

function titleFor(status: WelcomeStatus | null, flow: WelcomeFlow | null): string {
  if (!status) {
    if (flow === 'first-create')
      return '创建新库'
    if (flow === 'first-open')
      return '打开已有库'
    if (flow === null)
      return '正在检查存储位置'
    return '选择存储位置'
  }
  switch (status.kind) {
    case 'setup-required': return '欢迎使用 PaperBrain'
    case 'config-missing': return '找回存储位置'
    case 'config-unreadable': return '无法读取存储位置配置'
    case 'config-invalid': return '存储位置配置无效'
    case 'config-write-error': return '无法保存存储位置'
    case 'setup-marker-write-error': return '无法保存首次设置状态'
    case 'directory-missing': return '存储目录不存在'
    case 'directory-invalid-path': return '请输入有效的绝对路径'
    case 'directory-not-folder': return '所选位置不是文件夹'
    case 'directory-ready': return '数据库可用'
    case 'directory-no-database': return '目录中没有数据库'
    case 'directory-unavailable': return '无法读写存储位置'
    case 'database-corrupt': return '数据库文件损坏'
    case 'starting': return '正在启动 PaperBrain'
  }
}

function descriptionFor(status: WelcomeStatus | null, flow: WelcomeFlow | null, settings: boolean): string {
  if (!status) {
    if (flow === 'first-create')
      return '选择一个空的现有文件夹。检查通过后，点击新建按钮才会创建数据库。'
    if (flow === 'first-open')
      return '选择包含 PaperBrain 数据库的现有文件夹。检查通过后，点击按钮启动。'
    if (flow === null)
      return '正在读取设置并检查数据库。'
    return '输入或浏览选择文件夹，输入路径后会自动检查。'
  }
  switch (status.kind) {
    case 'setup-required': return '首次使用请选择创建新库，或打开已有库。'
    case 'config-missing': return '找不到已保存的存储位置。请找回原库、选择其他库，或在空目录中明确新建。'
    case 'config-unreadable': return '配置文件无法打开。修复文件权限或磁盘问题后重试，也可选择存储目录继续。'
    case 'config-invalid': return '配置文件可读取，但内容格式或字段无效。修复配置后重试，或选择另一个存储目录。'
    case 'config-write-error': return '已检查存储目录，但无法保存位置配置。修复配置目录的权限或磁盘问题后重试。'
    case 'setup-marker-write-error': return '存储位置已配置，但无法记录首次设置完成状态。修复 userData 写入问题后重试。'
    case 'directory-missing': return '配置的存储目录当前不存在。连接对应磁盘后重试，或定位已有 PaperBrain 数据库。'
    case 'directory-invalid-path': return '请输入完整的绝对路径，或使用系统目录选择器定位一个现有文件夹。'
    case 'directory-not-folder': return '存储位置必须是现有文件夹。'
    case 'directory-ready': return settings
      ? '已找到可用的 PaperBrain 数据库。确认后将切换到此库。'
      : flow === 'first-create'
        ? '此目录已包含 PaperBrain 数据库。请返回并选择打开已有库。'
        : '已找到可用的 PaperBrain 数据库。确认后才会保存此位置并启动应用。'
    case 'directory-no-database': return status.empty
      ? flow === 'first-open'
        ? '此目录为空。若要在这里创建新库，请切换到“创建新库”。'
        : settings
          ? '此目录为空。确认后将在此新建数据库。'
          : '此目录为空。点击新建按钮后才会在这里创建数据库。'
      : status.configured
        ? '配置的目录中没有数据库。如果是误删，请恢复 server.sqlite；也可选择其他已有库或空目录新建。'
        : '此目录包含其他内容但没有 PaperBrain 数据库。请选择已有库，或改选空目录。'
    case 'directory-unavailable': return '存储目录或数据库无法读写。修复权限、磁盘或文件占用问题后重试。'
    case 'database-corrupt': return 'PaperBrain 无法读取此数据库。原文件会保留；修复后可以重试，或选择其他已有库。'
    case 'starting': return '存储位置已确认，正在初始化数据库服务。'
  }
}

function detailFor(status: WelcomeStatus | null): string {
  if (!status)
    return ''
  switch (status.kind) {
    case 'config-missing': return ''
    case 'config-unreadable': return status.error.replaceAll(status.configPath, '配置文件')
    case 'config-invalid': return status.reason
    case 'config-write-error': return status.error.replaceAll(status.configPath, '配置文件')
    case 'setup-marker-write-error': return status.error
    case 'setup-required': return ''
    case 'directory-missing':
    case 'directory-invalid-path':
    case 'directory-not-folder': return status.path
    case 'directory-ready': return status.path
    case 'directory-no-database': return status.path
    case 'directory-unavailable': return `${status.path}\n${status.error}`
    case 'database-corrupt': return `${status.databaseFile}\n${status.detail}`
    case 'starting': return ''
  }
}

// Windows 路径宽松同判：统一小写、正斜杠转反斜杠、去尾部分隔符
function normalizeDir(p: string): string {
  return p.trim().toLowerCase().replaceAll('/', '\\').replace(/\\+$/, '')
}

/**
 * @description 向导步骤指示：选择 → 存储目录 → 外观三步。
 * @param active 当前步骤序号。
 * @returns 步骤指示条。
 */
function StepDots({ active, firstLabel }: { active: 1 | 2 | 3, firstLabel: string }): React.JSX.Element {
  const labels = [firstLabel, '存储目录', '外观']
  const dotCls = (isActive: boolean): string =>
    cn(
      'flex size-5 flex-none items-center justify-center rounded-full border text-[11px]',
      isActive ? 'border-primary bg-primary text-white' : 'border-chipborder bg-panel-soft text-muted',
    )
  const labelCls = (isActive: boolean): string =>
    cn('flex items-center gap-1.5', isActive ? 'font-medium text-text' : 'text-muted')
  return (
    <div className="mb-5 flex items-center gap-2 text-xs">
      {labels.map((label, index) => (
        <span key={label} className="flex items-center gap-2">
          {index > 0
            ? <span aria-hidden="true" className="h-px w-7 flex-none bg-chipborder" />
            : null}
          <span className={labelCls(active === index + 1)}>
            <span className={dotCls(active === index + 1)}>{index + 1}</span>
            {label}
          </span>
        </span>
      ))}
    </div>
  )
}

/**
 * @description 向导外观步骤：主题、配色方案与字号三组即时生效的选择器，完成后进入主界面。
 * @param settings 是否设置页重跑入口（完成按钮文案与收尾动作不同）。
 * @remarks 仅在库选定（后端可用）后挂载，写入直接走库内设置。
 */
function AppearanceStep({ settings, onFinish }: { settings: boolean, onFinish: () => void }): React.JSX.Element {
  const qc = useQueryClient()
  const config = useQuery({
    queryKey: ['config'],
    queryFn: () => window.api.getConfig(),
  })
  const raw = (config.data ?? {}) as Record<string, unknown>
  const themeSetting = normalizeTheme(raw.theme)
  const schemeRef = normalizeThemeSchemeRef(raw.themeScheme)
  const uiFontSize = normalizeUiFontSize(raw.uiFontSize)

  const saveTheme = (v: ThemeSetting): void => {
    if (v === themeSetting)
      return
    void saveSetting({ theme: v }).then(() => qc.invalidateQueries({
      queryKey: ['config'],
    }))
    void broadcastUiTheme(v)
  }
  const saveScheme = (v: ThemeSchemeRef): void => {
    if (v === schemeRef)
      return
    void saveSetting({ themeScheme: v }).then(() => qc.invalidateQueries({
      queryKey: ['config'],
    }))
    void broadcastUiThemeScheme(v, null)
  }
  const saveFontSize = (n: number): void => {
    if (n === uiFontSize)
      return
    void saveSetting({ uiFontSize: n }).then(() => qc.invalidateQueries({
      queryKey: ['config'],
    }))
    broadcastUiFontSize(n)
  }

  return (
    <>
      <StepDots active={3} firstLabel={settings ? '选择' : '欢迎'} />
      <h1 className="text-xl font-semibold leading-6">外观偏好</h1>
      <p className="mt-1 text-sm leading-6 text-muted">
        选择界面外观，选卡即时生效并保存；保持默认也可以，之后随时在设置中调整。
      </p>
      <div className="mt-5">
        <div className="mb-2 text-sm font-medium text-muted">主题</div>
        <Segmented label="主题" value={themeSetting} options={THEME_OPTIONS} onChange={saveTheme} />
      </div>
      <div className="mt-4">
        <div className="mb-2 text-sm font-medium text-muted">配色方案</div>
        <div className="flex flex-wrap gap-2">
          {THEME_SCHEMES.map(scheme => (
            <Button
              key={scheme.id}
              variant="ghost"
              type="button"
              aria-pressed={schemeRef === scheme.id}
              onClick={() => saveScheme(scheme.id)}
              className={cn(
                'rounded-md border px-3 py-1.5 text-sm',
                schemeRef === scheme.id
                  ? 'border-primary bg-blue-soft text-primary hover:bg-blue-soft'
                  : 'border-chipborder bg-panel text-text hover:bg-hover',
              )}
            >
              {scheme.name}
            </Button>
          ))}
        </div>
      </div>
      <div className="mt-4">
        <div className="mb-2 text-sm font-medium text-muted">界面字号</div>
        <Segmented label="界面字号" value={uiFontSize} options={UI_FONT_SIZES} onChange={saveFontSize} />
      </div>
      <div className="mt-7 flex items-center justify-end">
        <Button type="button" size="lg" onClick={onFinish} className="text-sm">
          <Check />
          {settings ? '完成' : '进入 PaperBrain'}
        </Button>
      </div>
    </>
  )
}

export default function Welcome({ entry, onStarted }: WelcomeProps): React.JSX.Element {
  const settings = entry === 'settings'
  const [status, setStatus] = useState<WelcomeStatus | null>(null)
  const [flow, setFlow] = useState<WelcomeFlow | null>(settings ? 'choose' : null)
  const [path, setPath] = useState('')
  const [busy, setBusy] = useState(false)
  const [actionError, setActionError] = useState('')
  const [pathDirty, setPathDirty] = useState(false)
  /* settings 态：终按钮按下后先在本卡内确认，确认才写配置 */
  const [confirming, setConfirming] = useState(false)
  const [confirmCreate, setConfirmCreate] = useState(false)
  /* settings 态：换库配置已落盘、主进程即将自动重启 */
  const [restarting, setRestarting] = useState(false)
  /* settings 态当前库路径：所选目录与当前库相同时置灰终按钮，避免无意义重启 */
  const [currentDataDir, setCurrentDataDir] = useState('')
  const pathRef = useRef('')

  /* boot 态切壳并清掉 boot 查询参数：刷新后直接进主界面，不再落回引导页；file:// 下个别环境拒绝改写 history，只损失这层便利 */
  const handleStarted = useCallback(() => {
    onStarted()
    if (settings)
      return
    try {
      window.history.replaceState(null, '', window.location.pathname)
    }
    catch {
      /* 忽略 */
    }
  }, [onStarted, settings])

  /* 库已选定（boot 选库成功或 settings 保持当前库）→ 进入外观步骤；此步后不回退 */
  function enterAppearance(): void {
    setFlow('appearance')
    setStatus(null)
    setActionError('')
    setPathDirty(false)
    setConfirming(false)
  }

  /* 外观步骤完成：boot 切回主界面，settings 关弹窗 */
  function finishWizard(): void {
    if (settings)
      onStarted()
    else handleStarted()
  }

  const refresh = useCallback(async (): Promise<void> => {
    setBusy(true)
    setActionError('')
    try {
      const next = await window.api.welcomeGet()
      /* 存储已就绪而渲染层仍带引导参数（启动后刷新等竞态）：直接切回主界面 */
      if (next.kind === 'directory-ready') {
        handleStarted()
        return
      }
      setStatus(next)
      if (next.kind === 'setup-required')
        setFlow('choose')
      else if (next.kind === 'config-missing')
        setFlow('recovery')
      else setFlow(current => current ?? 'recovery')
      if ('path' in next) {
        pathRef.current = next.path
        setPath(next.path)
      }
      else if (next.kind === 'config-write-error' || next.kind === 'setup-marker-write-error') {
        pathRef.current = next.dataDir
        setPath(next.dataDir)
      }
    }
    catch (err) {
      setFlow('recovery')
      setActionError(err instanceof Error
        ? err.message
        : String(err))
    }
    finally {
      setBusy(false)
    }
  }, [handleStarted])

  const inspectPath = useCallback(async (selectedPath = path): Promise<void> => {
    const target = selectedPath.trim()
    if (pathRef.current === selectedPath) {
      pathRef.current = target
      setPath(target)
    }
    setPathDirty(false)
    setBusy(true)
    setActionError('')
    try {
      const next = await window.api.welcomeInspectDir(target)
      if (pathRef.current === target) {
        setStatus(next)
        if ('path' in next) {
          pathRef.current = next.path
          setPath(next.path)
        }
      }
    }
    catch (err) {
      setActionError(err instanceof Error
        ? err.message
        : String(err))
    }
    finally {
      setBusy(false)
    }
  }, [path])

  useEffect(() => {
    // settings 态不读启动状态：当前库必然可用，直接进选择步骤，也避免对当前库重复 quick_check；只取当前库路径做同库防呆
    if (settings) {
      window.api
        .storageGet()
        .then(info => setCurrentDataDir(info.dataDir))
        .catch(e => logger().error(`[welcome] storageGet failed: ${String((e as Error)?.message || e)}`))
      return
    }
    void refresh()
  }, [refresh, settings])

  useEffect(() => {
    if (!pathDirty || busy || !path.trim())
      return
    const timer = window.setTimeout(() => void inspectPath(path), 500)
    return () => window.clearTimeout(timer)
  }, [path, pathDirty, busy, inspectPath])

  async function applySelectedPath(createConfirmed = false): Promise<void> {
    const target = path.trim()
    if (!target)
      return
    if (pathRef.current === path) {
      pathRef.current = target
      setPath(target)
    }
    setBusy(true)
    setActionError('')
    try {
      const next = await window.api.welcomeUseDir(target, createConfirmed)
      if (next.kind === 'starting') {
        if (settings)
          setRestarting(true)
        else enterAppearance()
        return
      }
      if (pathRef.current === target) {
        setStatus(next)
        if ('path' in next) {
          pathRef.current = next.path
          setPath(next.path)
        }
      }
    }
    catch (err) {
      setActionError(err instanceof Error
        ? err.message
        : String(err))
    }
    finally {
      setBusy(false)
    }
  }

  function beginFirstSetup(next: 'first-open' | 'first-create'): void {
    setFlow(next)
    setPath('')
    pathRef.current = ''
    setPathDirty(false)
    setStatus(null)
    setActionError('')
    setConfirming(false)
  }

  function backToFirstSetup(): void {
    setFlow('choose')
    setPath('')
    pathRef.current = ''
    setPathDirty(false)
    setStatus({ kind: 'setup-required' })
    setActionError('')
    setConfirming(false)
  }

  async function choosePath(): Promise<void> {
    setActionError('')
    setConfirming(false)
    try {
      const result = await window.api.welcomePickDir()
      if (!result.canceled && result.path) {
        pathRef.current = result.path
        setPath(result.path)
        setPathDirty(false)
        setStatus(null)
        await inspectPath(result.path)
      }
    }
    catch (err) {
      setBusy(false)
      setActionError(err instanceof Error
        ? err.message
        : String(err))
    }
  }

  async function reveal(target: string): Promise<void> {
    try {
      await window.api.welcomeReveal(target)
    }
    catch (err) {
      setActionError(err instanceof Error
        ? err.message
        : String(err))
    }
  }

  const currentPath = status && 'path' in status
    ? status.path
    : status?.kind === 'config-write-error' || status?.kind === 'setup-marker-write-error'
      ? status.dataDir
      : ''
  const databasePath = status?.kind === 'database-corrupt'
    ? status.databaseFile
    : currentPath
  const showDetails = Boolean(detailFor(status) || actionError)
  const sameDir = settings
    && Boolean(currentDataDir)
    && status?.kind === 'directory-ready'
    && normalizeDir(status.path) === normalizeDir(currentDataDir ?? '')

  function retryCurrent(): void {
    // settings 态没有启动状态可刷新：目录类状态一律重查当前输入路径
    if (settings) {
      void inspectPath()
      return
    }
    if (
      status?.kind === 'config-missing'
      || status?.kind === 'config-invalid'
      || status?.kind === 'config-unreadable'
      || status?.kind === 'setup-marker-write-error'
    ) {
      void refresh()
    }
    else if (currentPath) {
      void inspectPath()
    }
    else {
      void refresh()
    }
  }

  /* 确认条只在存在可切换目标时呈现（路径改动会清 status，确认条随之消失） */
  const confirmVisible = confirming
    && (status?.kind === 'directory-ready'
      || (status?.kind === 'directory-no-database' && status.empty))

  const fromChoose = flow === 'first-open' || flow === 'first-create'

  const content = settings && restarting
    ? (
        <div>
          <div className="text-xl font-semibold leading-6">正在切换库</div>
          <p className="mt-2 break-all text-sm leading-6 text-muted">{path}</p>
          <p className="mt-1 text-sm leading-6 text-muted">配置已保存，应用即将自动重启以切换到新库。</p>
        </div>
      )
    : (
        <>
          {flow === null
            ? (
                <div className="rounded-md border border-panel-border bg-panel-soft px-3 py-3 text-sm text-muted">正在读取设置并检查数据库…</div>
              )
            : flow === 'appearance'
              ? (
                  <AppearanceStep settings={settings} onFinish={finishWizard} />
                )
              : flow === 'choose'
                ? (
                    <>
                      <StepDots active={1} firstLabel={settings ? '选择' : '欢迎'} />
                      <div className="flex items-center gap-3">
                        <img src="assets/logo.png" alt="" className="size-11 flex-none rounded-lg" />
                        <h1 className="text-xl font-semibold leading-6">
                          {settings ? '选择论文库' : '欢迎使用 PaperBrain'}
                        </h1>
                      </div>
                      <p className="mt-2 text-sm leading-6 text-muted">
                        {settings
                          ? '指向另一个已有库，或选择空目录新建。切换不会复制数据，原库保留在原位置。'
                          : '论文知识图谱与研究工作台。开始之前，先确定你的论文库放在哪里——数据完全保存在本地，随时可以迁移。'}
                      </p>
                      <div className="mt-6 flex flex-col gap-3">
                        <Button
                          variant="ghost"
                          type="button"
                          disabled={busy}
                          onClick={() => beginFirstSetup('first-create')}
                          className="h-auto border border-chipborder px-4 py-3 text-left"
                        >
                          <Plus />
                          <span className="flex-none text-sm font-medium">创建新库</span>
                          <span className="min-w-0 whitespace-normal text-xs leading-5 text-muted">选择一个空文件夹，新建 PaperBrain 数据库</span>
                        </Button>
                        <Button
                          variant="ghost"
                          type="button"
                          disabled={busy}
                          onClick={() => beginFirstSetup('first-open')}
                          className="h-auto border border-chipborder px-4 py-3 text-left"
                        >
                          <FolderOpen />
                          <span className="flex-none text-sm font-medium">打开已有库</span>
                          <span className="min-w-0 whitespace-normal text-xs leading-5 text-muted">定位包含 PaperBrain 数据库的现有文件夹</span>
                        </Button>
                        {settings && currentDataDir
                          ? (
                              <Button
                                variant="ghost"
                                type="button"
                                disabled={busy}
                                onClick={enterAppearance}
                                className="h-auto border border-chipborder px-4 py-3 text-left"
                              >
                                <Bookmark />
                                <span className="flex-none text-sm font-medium">保持当前库</span>
                                <span className="min-w-0 whitespace-normal text-xs leading-5 text-muted">{currentDataDir}</span>
                              </Button>
                            )
                          : null}
                      </div>
                    </>
                  )
                : (
                    <>
                      <StepDots active={2} firstLabel={settings ? '选择' : '欢迎'} />
                      {fromChoose
                        ? (
                            <Button variant="ghost" type="button" size="xs" onClick={backToFirstSetup} className="mb-4 h-auto">
                              <ArrowLeft />
                              返回
                            </Button>
                          )
                        : null}
                      <h1 className="text-xl font-semibold leading-6">{titleFor(status, flow)}</h1>
                      <p className="mt-1 text-sm leading-6 text-muted">{descriptionFor(status, flow, settings)}</p>
                      <label htmlFor="storage-path" className="mb-1.5 mt-5 block text-sm font-medium text-muted">存储目录</label>
                      <div className="flex gap-2">
                        <Input
                          id="storage-path"
                          size="lg"
                          value={path}
                          onChange={(event) => {
                            const value = event.target.value
                            pathRef.current = value
                            setPath(value)
                            setPathDirty(true)
                            setStatus(null)
                            setActionError('')
                          }}
                          placeholder="输入现有文件夹的绝对路径"
                          className="min-w-0 flex-1"
                        />
                        <Button variant="ghost" type="button" size="lg" disabled={busy} onClick={() => void choosePath()} className="shrink-0 px-3 text-sm">
                          <FolderOpen />
                          浏览…
                        </Button>
                      </div>

                      {showDetails
                        ? (
                            <div className="mt-4 max-h-28 overflow-auto rounded-md border border-panel-border bg-panel-soft px-3 py-2 font-mono text-xs leading-5 text-muted">
                              {actionError || detailFor(status)}
                            </div>
                          )
                        : null}

                      {confirmVisible
                        ? (
                            <div className="mt-6 rounded-md border border-panel-border bg-panel-soft px-3 py-3">
                              <div className="break-all text-sm text-text">
                                切换到
                                {path}
                                ？
                              </div>
                              <div className="mt-1 text-xs leading-5 text-muted">
                                数据不会复制，原库保留在原位置；应用将重启以生效。
                                {confirmCreate ? ' 新库为空库，稍后可通过迁移把现有数据搬过去。' : ''}
                              </div>
                              <DialogFooter
                                className="mt-3"
                                cancel={{
                                  onClick: () => setConfirming(false),
                                  disabled: busy,
                                }}
                                confirm={{
                                  label: confirmCreate ? '确认新建' : '确认切换',
                                  onClick: () => void applySelectedPath(confirmCreate),
                                  disabled: busy,
                                }}
                              />
                            </div>
                          )
                        : (
                            <div className="mt-6 flex flex-wrap items-center justify-between gap-3">
                              <div className="flex flex-wrap gap-2">
                                {status?.kind === 'directory-no-database' && status.empty && flow !== 'first-open'
                                  ? (
                                      settings
                                        ? (
                                            <Button
                                              type="button"
                                              size="lg"
                                              disabled={busy}
                                              onClick={() => {
                                                setConfirmCreate(true)
                                                setConfirming(true)
                                              }}
                                              className="px-3.5 text-sm"
                                            >
                                              <Plus />
                                              在此新建库
                                            </Button>
                                          )
                                        : (
                                            <Button type="button" size="lg" disabled={busy} onClick={() => void applySelectedPath(true)} className="px-3.5 text-sm">
                                              <Database />
                                              新建数据库并启动
                                            </Button>
                                          )
                                    )
                                  : null}
                                {status?.kind === 'directory-no-database' && status.empty && flow === 'first-open'
                                  ? (
                                      <Button type="button" disabled={busy} onClick={() => setFlow('first-create')} variant="ghost" size="lg" className="px-3">
                                        <ArrowLeftRight />
                                        切换到创建新库
                                      </Button>
                                    )
                                  : null}
                                {status?.kind === 'directory-ready' && flow !== 'first-create'
                                  ? (
                                      settings
                                        ? (
                                            <Button
                                              type="button"
                                              size="lg"
                                              disabled={busy || sameDir}
                                              title={sameDir ? '此目录就是当前使用的库' : undefined}
                                              onClick={() => {
                                                setConfirmCreate(false)
                                                setConfirming(true)
                                              }}
                                              className="px-3.5 text-sm"
                                            >
                                              <Check />
                                              切换到此库
                                            </Button>
                                          )
                                        : (
                                            <Button type="button" size="lg" disabled={busy} onClick={() => void applySelectedPath(false)} className="px-3.5 text-sm">
                                              <Play />
                                              使用此库并启动
                                            </Button>
                                          )
                                    )
                                  : null}
                                {status?.kind === 'directory-ready' && flow === 'first-create'
                                  ? (
                                      <Button type="button" disabled={busy} onClick={() => setFlow('first-open')} variant="ghost" size="lg" className="px-3">
                                        <ArrowLeftRight />
                                        切换到打开已有库
                                      </Button>
                                    )
                                  : null}
                                {status?.kind === 'config-unreadable' || status?.kind === 'config-invalid'
                                  ? (
                                      <Button type="button" size="lg" disabled={busy} onClick={retryCurrent} className="px-3.5 text-sm">
                                        <Wrench />
                                        修复后重试
                                      </Button>
                                    )
                                  : null}
                                {status?.kind === 'config-write-error'
                                  ? (
                                      <Button type="button" size="lg" disabled={busy} onClick={() => void applySelectedPath(false)} className="px-3.5 text-sm">
                                        <RefreshCw />
                                        重试保存
                                      </Button>
                                    )
                                  : null}
                                {status?.kind === 'setup-marker-write-error'
                                  ? (
                                      <Button type="button" size="lg" disabled={busy} onClick={retryCurrent} className="px-3.5 text-sm">
                                        <RefreshCw />
                                        重试保存
                                      </Button>
                                    )
                                  : null}
                                {status?.kind === 'directory-missing' || status?.kind === 'directory-unavailable' || status?.kind === 'database-corrupt'
                                  ? (
                                      <Button type="button" size="lg" disabled={busy} onClick={retryCurrent} className="px-3.5 text-sm">
                                        <Wrench />
                                        修复后重试
                                      </Button>
                                    )
                                  : null}
                                {databasePath
                                  && status?.kind !== 'config-missing'
                                  && (status?.kind !== 'directory-no-database' || !status.empty)
                                  ? (
                                      <Button variant="ghost" type="button" size="lg" onClick={() => void reveal(databasePath)} className="px-3 text-sm">
                                        <FolderOpen />
                                        打开所在位置
                                      </Button>
                                    )
                                  : null}
                                {sameDir
                                  ? (
                                      <span className="self-center text-xs text-muted">此目录就是当前使用的库</span>
                                    )
                                  : null}
                              </div>
                              {!settings
                                ? (
                                    <Button variant="ghost" type="button" size="lg" onClick={() => window.api.winClose()} className="px-3.5 text-sm">
                                      <LogOut />
                                      退出
                                    </Button>
                                  )
                                : null}
                            </div>
                          )}
                      {busy
                        ? <div className="mt-3 text-right text-xs text-muted">正在检查…</div>
                        : null}
                    </>
                  )}
        </>
      )

  if (settings) {
    return (
      <ModalShell
        z={OVERLAY_Z.flow}
        ariaLabel="切换论文库"
        panelClassName="w-[min(40rem,100%)]"
        onDismiss={restarting ? undefined : onStarted}
        dismissOnBackdrop={!restarting}
        escClose={!restarting}
      >
        <div className="p-8">{content}</div>
      </ModalShell>
    )
  }

  return (
    <main className="min-h-screen bg-win text-text">
      <header className="fixed inset-x-0 top-0 z-[200] flex h-11 items-center justify-end bg-win px-0 [-webkit-app-region:drag]">
        <div className="flex h-full [-webkit-app-region:no-drag]">
          <Button variant="ghost" type="button" size="icon" aria-label="最小化" onClick={() => window.api.winMinimize()} className="w-11 h-auto rounded-md">
            <Minus />
          </Button>
          <Button variant="ghost" type="button" size="icon" aria-label="最大化" onClick={() => window.api.winMaximize()} className="w-11 h-auto rounded-md">
            <Square />
          </Button>
          <Button variant="ghost" type="button" size="icon" aria-label="退出" onClick={() => window.api.winClose()} className="w-11 h-auto rounded-md hover:bg-danger hover:text-white">
            <X />
          </Button>
        </div>
      </header>

      <div className="flex min-h-screen items-center justify-center px-6 py-14">
        <section className="w-[min(40rem,100%)] rounded-lg border border-chipborder bg-panel p-8 shadow-pb-float">
          {content}
        </section>
      </div>
    </main>
  )
}
