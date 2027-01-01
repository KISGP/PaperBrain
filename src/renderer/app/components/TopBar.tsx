import ThemeToggleButton from '@renderer/app/components/ThemeToggleButton'
import { useTitlebarControls } from '@renderer/app/components/TitlebarControls'
import { useApp } from '@renderer/app/hooks/useApp'
import { Button } from '@renderer/components/ui/Button'
import ButtonGroup from '@renderer/components/ui/ButtonGroup'
import { cn } from '@renderer/lib/cn'
import { logger } from '@renderer/lib/logger'
import { isPaperView, useUiStore } from '@renderer/store/store'
import { TopBar as skin } from '@renderer/themes/parts/app'
import Surface from '@renderer/themes/Surface'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Copy, Minus, PanelRight, RefreshCw, Settings, Square, X } from 'lucide-react'
import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import toast from 'react-hot-toast'

function observeWindowActions(element: HTMLDivElement | null) {
  const shell = element?.closest<HTMLElement>('.workspace-shell')
  if (!element || !shell)
    return

  const observer = new ResizeObserver(([entry]) => {
    shell.style.setProperty('--window-actions-width', `${entry.borderBoxSize[0].inlineSize}px`)
  })
  observer.observe(element, { box: 'border-box' })
  return () => {
    observer.disconnect()
    shell.style.removeProperty('--window-actions-width')
  }
}

/**
 * @description 在内容区右上角显示主题、详情栏与窗口控件。
 */
export default function TopBar() {
  const view = useUiStore(state => state.view)
  const inspectorOpen = useUiStore(state => state.inspectorOpen)
  const { settings, setInspectorOpen, setGraphSettingsOpen } = useApp()
  const qc = useQueryClient()
  const syncConfiguration = useQuery({
    queryKey: ['sync-configuration'],
    queryFn: () => window.api.syncGetConfiguration(),
    enabled: settings.showSyncButton === true,
  })
  const { target: controlsTarget } = useTitlebarControls()
  const shareHeader = controlsTarget !== null
  const [isMax, setIsMax] = useState(false)
  const [syncing, setSyncing] = useState(false)

  useEffect(() => {
    try {
      const un = window.api.onMaximized?.(setIsMax)
      return () => un?.()
    }
    catch {
      /* ignore */
    }
  }, [])

  const runSync = async () => {
    if (
      syncing
      || !syncConfiguration.data?.target
      || !syncConfiguration.data.enabled
    ) {
      return
    }
    setSyncing(true)
    try {
      const result = await window.api.syncRun()
      toast.success(
        result.conflicts
          ? `同步完成，${result.conflicts} 个冲突等待处理`
          : `同步完成：文件上传 ${result.uploadedFiles} 个，下载 ${result.downloadedFiles} 个`,
      )
      await qc.invalidateQueries({
        queryKey: ['sync-configuration'],
      })
    }
    catch (error) {
      const message = error instanceof Error
        ? error.message
        : String(error)
      logger().error(`[sync] 标题栏同步失败: ${message}`)
      toast.error(message)
      await qc.invalidateQueries({
        queryKey: ['sync-configuration'],
      })
    }
    finally {
      setSyncing(false)
    }
  }

  const iconBtn
    = `group-icon cursor-pointer [-webkit-app-region:no-drag] ${skin.iconBtn}`

  const controls = (
    <ButtonGroup
      ref={observeWindowActions}
      size="sm"
      aria-label="应用与窗口操作"
      className={cn('window-actions relative z-50 flex-none self-center [-webkit-app-region:no-drag]', skin.container)}
      style={{
        transform: !shareHeader
          ? 'translateY(var(--shell-content-inset-y)) translateX(calc(var(--shell-content-inset-x) * -1))'
          : undefined,
      }}
    >
      <Surface variant="toolbar" />
      {settings.showSyncButton === true
        ? (
            <Button
              variant="ghost"
              type="button"
              className={cn(iconBtn, 'disabled:cursor-default')}
              aria-label={
                syncing
                  ? '正在同步'
                  : syncConfiguration.data?.target
                    && !syncConfiguration.data.enabled
                    ? '同步已关闭'
                    : '立即同步'
              }
              title={
                syncConfiguration.isLoading
                  ? '正在读取同步目标…'
                  : syncConfiguration.data?.target
                    ? syncConfiguration.data.enabled
                      ? '立即同步'
                      : '同步已关闭'
                    : '请先配置同步目标'
              }
              disabled={
                syncing
                || syncConfiguration.isLoading
                || !syncConfiguration.data?.target
                || !syncConfiguration.data.enabled
              }
              onClick={() => void runSync()}
            >
              <RefreshCw size={15} className={syncing ? skin.RefreshCw : ''} />
            </Button>
          )
        : null}
      <ThemeToggleButton />
      {isPaperView(view)
        ? (
            <Button
              variant="ghost"
              type="button"
              className={cn(
                iconBtn,
                inspectorOpen ? skin.ButtonBgAccent : '',
              )}
              aria-label={inspectorOpen ? '收起详情栏' : '展开详情栏'}
              aria-pressed={inspectorOpen}
              title={inspectorOpen ? '收起详情栏' : '展开详情栏'}
              onClick={() => setInspectorOpen(v => !v)}
            >
              <PanelRight size={15} />
            </Button>
          )
        : null}
      {view === 'graph'
        ? (
            <Button
              variant="ghost"
              type="button"
              className={iconBtn}
              aria-label="图谱设置"
              title="图谱设置"
              onClick={() => setGraphSettingsOpen(true)}
            >
              <Settings size={15} />
            </Button>
          )
        : null}
      <div className={cn('h-5 w-px flex-none', skin.divBgHairline)} aria-hidden="true" />
      <div
        className="button-group-row"
        role="group"
        aria-label="窗口控制"
      >
        <Button
          variant="ghost"
          type="button"
          className={iconBtn}
          aria-label="最小化"
          onClick={() => window.api.winMinimize()}
        >
          <Minus size={13} />
        </Button>
        <Button
          variant="ghost"
          type="button"
          className={iconBtn}
          aria-label={isMax ? '还原' : '最大化'}
          onClick={() => window.api.winMaximize()}
        >
          {isMax
            ? <Copy size={13} />
            : <Square size={13} />}
        </Button>
        <Button
          variant="destructive"
          type="button"
          className={cn(iconBtn, skin.action)}
          aria-label="关闭"
          onClick={() => window.api.winClose()}
        >
          <X size={13} />
        </Button>
      </div>
    </ButtonGroup>
  )

  return (
    <div
      className={cn(
        'relative flex h-11 w-full flex-none items-center',
        skin.divBgTransparent,
        shareHeader && 'pointer-events-none',
      )}
      data-drag-region={shareHeader ? undefined : ''}
    >
      <div
        className={cn(
          'relative z-30 self-stretch',
          'min-w-0 flex-1',
          !shareHeader && '[-webkit-app-region:drag]',
        )}
        aria-hidden="true"
      />
      {shareHeader ? null : controls}
      {shareHeader
        ? createPortal(controls, controlsTarget)
        : null}
    </div>
  )
}
