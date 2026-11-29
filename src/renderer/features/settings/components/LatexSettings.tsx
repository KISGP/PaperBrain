import {
  LATEX_PREVIEW_RETENTION_DAYS,
  LATEX_PREVIEW_RETENTION_DEFAULT,
} from '@shared/lib/settingsMeta'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Download, FolderOpen, LoaderCircle, RefreshCw } from 'lucide-react'
import { useState } from 'react'
import toast from 'react-hot-toast'
import { useApp } from '@/app/hooks/useApp'
import { Button } from '@/components/ui/Button'
import SectionCard from '@/components/ui/SectionCard'
import Segmented from '@/components/ui/Segmented'
import { useLatexEngineDownload } from '@/features/latex/store/engineDownload'
import { cn } from '@/lib/cn'
import { logger } from '@/lib/logger'
import { saveSetting } from '@/lib/settings'
import { FIELD_CLS } from '@/styles/formField'
import { GroupCaption, SettingRow } from '../ui'

/**
 * @description Tectonic 引擎、宏包缓存和临时预览设置。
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
  const statusQuery = useQuery({
    queryKey: ['latex-engine-status', engineDir],
    queryFn: () => window.api.latexEngineStatus(),
  })

  const savePath = async (key: 'latexEngineDir' | 'latexCacheDir') => {
    try {
      const picked = await window.api.latexPickDirectory()
      if (picked.canceled || !picked.path)
        return
      await saveSetting({ [key]: picked.path })
      await qc.invalidateQueries({
        queryKey: ['config'],
      })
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
              variant="outline"
              type="button"
              disabled={busy || downloading}
              className={cn(FIELD_CLS, 'flex h-8 w-auto cursor-pointer items-center gap-1.5 px-3')}
              onClick={() => void install()}
            >
              {busy || downloading
                ? (
                    <LoaderCircle size={14} className="animate-spin" />
                  )
                : status?.installed
                  ? (
                      <RefreshCw size={14} />
                    )
                  : (
                      <Download size={14} />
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
              variant="outline"
              type="button"
              className={cn(FIELD_CLS, 'flex h-8 w-auto cursor-pointer items-center gap-1.5 px-3')}
              onClick={() => void savePath('latexEngineDir')}
            >
              <FolderOpen size={14} />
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
              variant="outline"
              type="button"
              className={cn(FIELD_CLS, 'flex h-8 w-auto cursor-pointer items-center gap-1.5 px-3')}
              onClick={() => void savePath('latexCacheDir')}
            >
              <FolderOpen size={14} />
              选择目录
            </Button>
          )}
        />
      </SectionCard>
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
                  .then(() => qc.invalidateQueries({
                    queryKey: ['config'],
                  }))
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
    </>
  )
}
