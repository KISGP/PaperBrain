import { useApp } from '@renderer/app/hooks/useApp'
import { Button } from '@renderer/components/ui/Button'
import { Input } from '@renderer/components/ui/Input'
import { ModalPresence } from '@renderer/components/ui/ModalShell'
import SectionCard from '@renderer/components/ui/SectionCard'
import Segmented from '@renderer/components/ui/Segmented'
import Switch from '@renderer/components/ui/Switch'
import ConfirmDialog from '@renderer/components/widget/ConfirmDialog'
import { OVERLEAF_UNBIND_NOTICE } from '@renderer/features/latex/lib/overleafLabels'
import { overleafBindingsQueryOptions, overleafStatusQueryOptions } from '@renderer/features/latex/lib/overleafQueries'
import { useLatexEngineDownload } from '@renderer/features/latex/store/engineDownload'
import { readOverleafAutoSync, saveOverleafAutoSyncSetting } from '@renderer/features/latex/store/overleafAutoSync'
import { GroupCaption, SettingRow } from '@renderer/features/settings/ui'
import { cn } from '@renderer/lib/cn'
import { logger } from '@renderer/lib/logger'
import { saveSetting } from '@renderer/lib/settings'
import { index as skin } from '@renderer/themes/parts/settings'
import {
  LATEX_OVERLEAF_AUTO_SYNC_MINUTES,
  LATEX_PREVIEW_RETENTION_DAYS,
  LATEX_PREVIEW_RETENTION_DEFAULT,
} from '@shared/lib/settingsMeta'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import Overleaf from '@thesvg/react/overleaf'
import { ChevronDown, Download, ExternalLink, Eye, EyeOff, FolderOpen, Link2, LoaderCircle, LogOut, RefreshCw, Unlink } from 'lucide-react'
import { lazy, Suspense, useState } from 'react'
import toast from 'react-hot-toast'

const LatexShortcutsCard = lazy(() => import('@renderer/features/settings/components/latex/LatexShortcuts'))

/** Overleaf 自动同步间隔档位选项（分钟）。 */
const AUTO_SYNC_MINUTE_OPTIONS = LATEX_OVERLEAF_AUTO_SYNC_MINUTES.map(minutes => ({
  label: String(minutes),
  value: minutes,
}))

/**
 * @description LaTeX 引擎、Overleaf 账号、宏包缓存和临时预览设置。
 */
export default function LatexSettings() {
  const { settings } = useApp()
  const qc = useQueryClient()
  const [busy, setBusy] = useState(false)
  const downloading = useLatexEngineDownload(state => state.task !== null)
  const engineDir = typeof settings.latexEngineDir === 'string'
    ? settings.latexEngineDir
    : ''
  const cacheDir = typeof settings.latexCacheDir === 'string'
    ? settings.latexCacheDir
    : ''
  const retentionValue = Number(settings.latexPreviewRetentionDays)
  const retention = (LATEX_PREVIEW_RETENTION_DAYS as readonly number[]).includes(retentionValue)
    ? retentionValue
    : LATEX_PREVIEW_RETENTION_DEFAULT
  const autoSync = readOverleafAutoSync(settings)
  const statusQuery = useQuery({
    queryKey: ['latex-engine-status', engineDir],
    queryFn: () => window.api.latexEngineStatus(),
  })
  const overleafStatusQuery = useQuery(overleafStatusQueryOptions)
  const overleafBindingsQuery = useQuery(overleafBindingsQueryOptions)
  const [overleafDetailsOpen, setOverleafDetailsOpen] = useState(false)
  const [overleafCookieHelpOpen, setOverleafCookieHelpOpen] = useState(false)
  const [overleafCookieDraft, setOverleafCookieDraft] = useState('')
  const [overleafCookieVisible, setOverleafCookieVisible] = useState(false)
  // 等待二次确认解绑的绑定行。
  const [unbindTarget, setUnbindTarget] = useState<{ paperId: string, workspaceRoot: string, projectName: string } | null>(null)
  const connectOverleaf = useMutation({
    mutationFn: () => window.api.latexOverleafConnect(overleafCookieDraft),
    onSuccess: async (result) => {
      setOverleafCookieDraft('')
      setOverleafCookieVisible(false)
      setOverleafCookieHelpOpen(false)
      toast.success(result.email
        ? `已连接 ${result.email}`
        : '已连接 Overleaf')
      await qc.invalidateQueries({
        queryKey: overleafStatusQueryOptions.queryKey,
      })
    },
    onError: (error) => {
      toast.error(`连接失败：${String((error)?.message ?? error)}`)
    },
  })
  const disconnectOverleaf = useMutation({
    mutationFn: () => window.api.latexOverleafDisconnect(),
    onSuccess: async () => {
      setOverleafCookieHelpOpen(false)
      toast.success('已断开 Overleaf 连接')
      await qc.invalidateQueries({
        queryKey: overleafStatusQueryOptions.queryKey,
      })
    },
    onError: (error) => {
      toast.error(`断开失败：${String((error)?.message ?? error)}`)
    },
  })
  const unbindOverleaf = useMutation({
    mutationFn: (binding: { paperId: string, workspaceRoot: string }) =>
      window.api.latexOverleafUnbind(binding.paperId, binding.workspaceRoot),
    onSuccess: async () => {
      setUnbindTarget(null)
      toast.success('已解除绑定')
      await qc.invalidateQueries({
        queryKey: overleafBindingsQueryOptions.queryKey,
      })
    },
    onError: (error) => {
      toast.error(`解除绑定失败：${String((error)?.message ?? error)}`)
    },
  })

  // 保存 Overleaf 自动同步设置并跨窗广播，同步面板监听后即时调整定时；落盘成功后回读配置。
  const saveOverleafAutoSync = async (patch: { latexOverleafAutoSync?: boolean, latexOverleafAutoSyncMinutes?: number }) => {
    await saveOverleafAutoSyncSetting(patch, autoSync)
  }

  const savePath = async (key: 'latexEngineDir' | 'latexCacheDir') => {
    try {
      const picked = await window.api.latexPickDirectory()
      if (picked.canceled || !picked.path)
        return
      await saveSetting({ [key]: picked.path })
      await qc.invalidateQueries({
        queryKey: ['latex-engine-status'],
      })
    }
    catch (e) {
      const message = String((e as Error)?.message ?? e)
      logger().error('[latex] 保存目录失败', message)
      toast.error(`保存目录失败：${message}`)
    }
  }

  const install = async () => {
    if (!engineDir) {
      toast.error('请先选择 Tectonic 引擎目录')
      return
    }
    if (!cacheDir) {
      toast.error('请先选择 TeX 宏包缓存目录')
      return
    }
    setBusy(true)
    try {
      const result = await window.api.latexEngineInstall()
      if (result.cancelled)
        return
      toast.success(`Tectonic ${result.version} 已安装`)
      await qc.invalidateQueries({
        queryKey: ['latex-engine-status'],
      })
    }
    catch (e) {
      const message = String((e as Error)?.message ?? e)
      logger().error('[latex] 安装 Tectonic 失败', message)
      toast.error(`安装 Tectonic 失败：${message}`)
    }
    finally {
      setBusy(false)
      useLatexEngineDownload.getState().clear()
    }
  }

  const status = statusQuery.data
  const statusText = statusQuery.isPending
    ? '正在检查'
    : statusQuery.isError
      ? '状态读取失败'
      : status?.installed
        ? `已安装 · ${status.version}`
        : '尚未安装'
  const retentionOptions = LATEX_PREVIEW_RETENTION_DAYS.map(days => ({
    label: `${days} 天`,
    value: days,
  }))
  const overleafStatus = overleafStatusQuery.data
  const overleafBusy = connectOverleaf.isPending || disconnectOverleaf.isPending
  const overleafNote = overleafStatusQuery.isPending
    ? (
        <span className={cn('inline-flex items-center', skin.label7)}>
          <LoaderCircle className={skin.LoaderCircle} />
          正在读取账号状态
        </span>
      )
    : overleafStatusQuery.isError
      ? '账号状态读取失败，请重试'
      : overleafStatus?.connected
        ? (
            <span className="break-all">
              已连接
              {overleafStatus.email
                ? ` · ${overleafStatus.email}`
                : null}
            </span>
          )
        : null
  const overleafControl = overleafStatusQuery.isPending
    ? null
    : overleafStatusQuery.isError
      ? (
          <Button
            variant="ghost"
            type="button"
            disabled={overleafStatusQuery.isFetching || overleafBusy}
            onClick={() => void overleafStatusQuery.refetch()}
          >
            {overleafStatusQuery.isFetching
              ? <LoaderCircle className={skin.LoaderCircle2} />
              : <RefreshCw />}
            重试
          </Button>
        )
      : overleafStatus?.connected
        ? (
            <Button
              variant="ghost"
              type="button"
              disabled={overleafBusy}
              onClick={() => disconnectOverleaf.mutate()}
            >
              {disconnectOverleaf.isPending
                ? <LoaderCircle className={skin.LoaderCircle2} />
                : <LogOut />}
              {disconnectOverleaf.isPending ? '正在断开' : '断开连接'}
            </Button>
          )
        : (
            <Button
              type="button"
              disabled={overleafBusy || !overleafCookieDraft.trim()}
              onClick={() => connectOverleaf.mutate()}
            >
              {connectOverleaf.isPending
                ? <LoaderCircle className={skin.LoaderCircle2} />
                : <Link2 />}
              {connectOverleaf.isPending ? '验证 Cookie' : '连接 Overleaf'}
            </Button>
          )

  const renderBinding = (binding: NonNullable<typeof overleafBindingsQuery.data>[number]) => (
    <div
      key={`${binding.paperId}:${binding.workspaceRoot}`}
      className={cn('flex items-center justify-between', skin.container12)}
    >
      <div className={cn('min-w-0', skin.secondary6)}>
        <div className={skin.container13} title={binding.paperTitle || binding.paperId}>
          {binding.paperTitle || binding.paperId}
          {' · '}
          {binding.workspaceRoot || '主工作区'}
        </div>
        <div className={skin.container14}>
          {binding.projectName}
          {binding.lastSyncedAt
            ? ` · 上次同步 ${new Date(binding.lastSyncedAt).toLocaleString()}`
            : ''}
        </div>
      </div>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        disabled={unbindOverleaf.isPending}
        onClick={() => setUnbindTarget({
          paperId: binding.paperId,
          workspaceRoot: binding.workspaceRoot,
          projectName: binding.projectName,
        })}
      >
        {unbindOverleaf.isPending
          ? <LoaderCircle className={skin.LoaderCircle2} />
          : <Unlink />}
        {unbindOverleaf.isPending ? '正在解绑' : '解绑'}
      </Button>
    </div>
  )

  return (
    <>
      <GroupCaption>Tectonic 引擎</GroupCaption>
      <SectionCard>
        <SettingRow
          label="引擎状态"
          description="PaperBrain 使用 Windows x64 版本的 Tectonic 编译 LaTeX。"
          note={statusText}
          control={(
            <Button
              variant="ghost"
              type="button"
              disabled={busy || downloading}
              onClick={() => void install()}
            >
              {busy || downloading
                ? (
                    <LoaderCircle className={skin.LoaderCircle2} />
                  )
                : status?.installed
                  ? (
                      <RefreshCw />
                    )
                  : (
                      <Download />
                    )}
              {busy || downloading
                ? '正在下载'
                : status?.installed ? '更新 Tectonic' : '安装 Tectonic'}
            </Button>
          )}
        />
        <SettingRow
          label="引擎目录"
          description="Tectonic 可执行文件会安装到此目录。"
          note={engineDir || '尚未选择目录'}
          control={(
            <Button
              variant="ghost"
              type="button"
              onClick={() => void savePath('latexEngineDir')}
            >
              <FolderOpen />
              选择目录
            </Button>
          )}
        />
        <SettingRow
          label="TeX 宏包缓存目录"
          description="Tectonic 首次编译时下载宏包，后续编译复用此缓存。"
          note={cacheDir || '尚未选择目录'}
          control={(
            <Button
              variant="ghost"
              type="button"
              onClick={() => void savePath('latexCacheDir')}
            >
              <FolderOpen />
              选择目录
            </Button>
          )}
        />
      </SectionCard>
      <GroupCaption>Overleaf</GroupCaption>
      <SectionCard>
        <div className={skin.container2}>
          <div className={cn('flex items-center', skin.container3)}>
            <Overleaf aria-hidden="true" className={cn('flex-none object-contain', skin.Overleaf)} />
            <span className={cn('min-w-0 flex-1', skin.label8)}>账号</span>
            <span className="flex w-7 items-center justify-center">
              <Button
                type="button"
                aria-expanded={overleafDetailsOpen}
                aria-controls="overleaf-settings-details"
                aria-label="Overleaf 账号详情"
                onClick={() => setOverleafDetailsOpen(open => !open)}
                variant="ghost"
                size="icon-sm"
                className="flex-none"
              >
                <ChevronDown
                  className={cn(skin.ChevronDown, overleafDetailsOpen && skin.ChevronDown2)}
                />
              </Button>
            </span>
          </div>
          {overleafDetailsOpen
            ? (
                <div id="overleaf-settings-details" className={skin.container15}>
                  {overleafStatusQuery.isSuccess && !overleafStatus?.connected
                    ? (
                        <>
                          <label htmlFor="overleaf-session-cookie" className={cn('block', skin.label9)}>
                            会话 Cookie
                          </label>
                          <div className="relative">
                            <Input
                              id="overleaf-session-cookie"
                              className={skin.Input2}
                              type={overleafCookieVisible ? 'text' : 'password'}
                              value={overleafCookieDraft}
                              onChange={event => setOverleafCookieDraft(event.target.value)}
                              disabled={overleafBusy}
                              placeholder="粘贴 Overleaf Cookie"
                              autoComplete="new-password"
                              spellCheck={false}
                              aria-label="Overleaf 会话 Cookie"
                            />
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon-sm"
                              className="absolute top-1/2 right-1 -translate-y-1/2"
                              aria-label={overleafCookieVisible ? '隐藏 Cookie' : '显示 Cookie'}
                              aria-pressed={overleafCookieVisible}
                              disabled={overleafBusy}
                              onClick={() => setOverleafCookieVisible(visible => !visible)}
                            >
                              {overleafCookieVisible
                                ? <EyeOff aria-hidden="true" />
                                : <Eye aria-hidden="true" />}
                            </Button>
                          </div>
                          <div className={cn('flex items-center justify-between', skin.container16)}>
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              aria-expanded={overleafCookieHelpOpen}
                              aria-controls="overleaf-cookie-help"
                              onClick={() => setOverleafCookieHelpOpen(open => !open)}
                            >
                              如何获取 Cookie
                              <ChevronDown className={cn(skin.ChevronDown, overleafCookieHelpOpen && skin.ChevronDown2)} />
                            </Button>
                            {overleafControl}
                          </div>
                        </>
                      )
                    : (
                        <div className={cn('flex items-center justify-between', skin.container17)}>
                          <div className={cn('min-w-0 flex-1', skin.secondary7)}>{overleafNote}</div>
                          {overleafControl}
                        </div>
                      )}
                  <div
                    id="overleaf-cookie-help"
                    hidden={!overleafCookieHelpOpen || !overleafStatusQuery.isSuccess || Boolean(overleafStatus?.connected)}
                    role="region"
                    aria-label="Cookie 获取步骤"
                    className={skin.container18}
                  >
                    <div className={cn('flex items-center justify-between', skin.container19)}>
                      <span className={skin.label10}>Cookie 获取步骤</span>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => void window.api.openExternal('https://www.overleaf.com')}
                      >
                        打开 Overleaf
                        <ExternalLink />
                      </Button>
                    </div>
                    <ul className={skin.ul}>
                      <li className={cn('flex items-start', skin.li)}>
                        <span className={cn('flex-none', skin.label11)} aria-hidden />
                        <span>
                          <span className={skin.label10}>登录 Overleaf</span>
                          ，在浏览器打开 Overleaf 并完成登录。
                        </span>
                      </li>
                      <li className={cn('flex items-start', skin.li)}>
                        <span className={cn('flex-none', skin.label11)} aria-hidden />
                        <span>
                          <span className={skin.label10}>打开 Cookie 列表</span>
                          ，按 F12，在 Application → Storage → Cookies 中选择
                          {' '}
                          <code className={skin.code}>www.overleaf.com</code>
                          。
                        </span>
                      </li>
                      <li className={cn('flex items-start', skin.li)}>
                        <span className={cn('flex-none', skin.label11)} aria-hidden />
                        <span>
                          <span className={skin.label10}>复制会话值</span>
                          ，找到
                          {' '}
                          <code className={skin.code}>overleaf_session2</code>
                          ，复制 Value 列并粘贴到输入框。
                        </span>
                      </li>
                    </ul>
                  </div>
                </div>
              )
            : null}
        </div>
        <SettingRow
          label="自动同步"
          description="打开的 LaTeX 工作区按设定间隔自动双向同步；删除与冲突仍会弹窗确认。"
          control={(
            <Switch
              checked={autoSync.enabled}
              label="Overleaf 自动同步"
              onChange={() => void saveOverleafAutoSync({ latexOverleafAutoSync: !autoSync.enabled })}
            />
          )}
        />
        <SettingRow
          label="同步间隔"
          description="自动同步的触发间隔，单位为分钟。"
          control={(
            <Segmented
              label="Overleaf 自动同步间隔（分钟）"
              value={autoSync.minutes}
              options={AUTO_SYNC_MINUTE_OPTIONS}
              disabled={!autoSync.enabled}
              onChange={value => void saveOverleafAutoSync({ latexOverleafAutoSyncMinutes: value })}
            />
          )}
        />
        <div className={skin.container2}>
          <div className={cn('flex items-center justify-between', skin.container19)}>
            <span className={skin.label12}>本机绑定</span>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={overleafBindingsQuery.isFetching}
              onClick={() => void overleafBindingsQuery.refetch()}
            >
              <RefreshCw className={cn(overleafBindingsQuery.isFetching && skin.RefreshCw)} />
            </Button>
          </div>
          {overleafBindingsQuery.isPending
            ? <div className={skin.secondary8}>正在读取本机绑定…</div>
            : overleafBindingsQuery.isError
              ? <div className={skin.secondary8} role="alert">本机绑定读取失败，请刷新列表重试。</div>
              : overleafBindingsQuery.data.length
                ? <div className={skin.container20}>{overleafBindingsQuery.data.map(renderBinding)}</div>
                : <div className={skin.secondary8}>暂无本机工作区绑定。</div>}
        </div>
      </SectionCard>
      <ModalPresence>
        {unbindTarget
          ? (
              <ConfirmDialog
                title="解除 Overleaf 绑定？"
                confirmText="解除绑定"
                busy={unbindOverleaf.isPending}
                onCancel={() => setUnbindTarget(null)}
                onConfirm={() => unbindOverleaf.mutate(unbindTarget)}
              >
                <p className={cn('break-all', skin.secondary9)}>
                  「
                  {unbindTarget.projectName}
                  」
                  {OVERLEAF_UNBIND_NOTICE}
                </p>
              </ConfirmDialog>
            )
          : null}
      </ModalPresence>
      <GroupCaption>临时预览</GroupCaption>
      <SectionCard>
        <SettingRow
          label="预览文件保留时长"
          description="应用启动时会清理超过此时长的临时 PDF。"
          control={(
            <Segmented
              label="LaTeX 预览文件保留时长"
              value={retention}
              options={retentionOptions}
              onChange={(value) => {
                void saveSetting({ latexPreviewRetentionDays: value })
                  .catch((e) => {
                    const message = String((e as Error)?.message ?? e)
                    logger().error('[latex] 保存预览保留时长失败', message)
                    toast.error(`保存预览保留时长失败：${message}`)
                  })
              }}
            />
          )}
        />
      </SectionCard>
      <Suspense fallback={<div role="status">正在加载 LaTeX 快捷键…</div>}>
        <LatexShortcutsCard />
      </Suspense>
    </>
  )
}
