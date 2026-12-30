/**
 * @description 设置页「关于」卡：当前版本、检查更新与静默安装。
 * 状态以 updater-state 事件推送为准（主进程状态机），快照查询仅做挂载初值。
 */

import { Button } from '@renderer/components/ui/Button'
import SectionCard from '@renderer/components/ui/SectionCard'
import { GroupCaption, SettingRow } from '@renderer/features/settings/ui'
import { fmtBytes } from '@renderer/lib/format'
import { listen } from '@renderer/lib/ipc'
import { index as skin } from '@renderer/themes/parts/settings'
import { type UpdaterSnapshot } from '@shared/updater'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Power, RefreshCw } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import toast from 'react-hot-toast'

const queryKey = ['updater-status']
const updateToastId = 'settings-updater'

export default function AboutCard() {
  const qc = useQueryClient()
  const statusQuery = useQuery({
    queryKey,
    queryFn: () => window.api.updaterStatus(),
  })
  const [checking, setChecking] = useState(false)
  const [installing, setInstalling] = useState(false)
  const snapshot = statusQuery.data
  const previousPhaseRef = useRef<UpdaterSnapshot['phase'] | undefined>(undefined)

  useEffect(
    () =>
      listen('updater-state', ({ payload }) => {
        qc.setQueryData(queryKey, payload)
      }),
    [qc],
  )

  useEffect(() => {
    if (!snapshot)
      return
    if (previousPhaseRef.current === 'checking' && snapshot.phase === 'idle' && !snapshot.error)
      toast.success('已是最新版本', { id: updateToastId })
    else
      showUpdateToast(snapshot)
    previousPhaseRef.current = snapshot.phase
  }, [snapshot])

  useEffect(() => () => toast.dismiss(updateToastId), [])

  const check = async () => {
    setChecking(true)
    toast.loading('正在检查更新…', { id: updateToastId })
    try {
      const s = await window.api.updaterCheck()
      qc.setQueryData(queryKey, s)
      if (s.phase === 'idle' && !s.error)
        toast.success('已是最新版本', { id: updateToastId })
    }
    catch (error) {
      toast.error(error instanceof Error
        ? error.message
        : String(error), { id: updateToastId })
    }
    finally {
      setChecking(false)
    }
  }

  const install = async () => {
    setInstalling(true)
    try {
      await window.api.updaterInstall()
    }
    catch (error) {
      setInstalling(false)
      toast.error(error instanceof Error
        ? error.message
        : String(error), { id: updateToastId })
    }
  }

  const phase = snapshot?.phase ?? 'idle'
  const busy = checking || phase === 'checking' || phase === 'downloading'

  return (
    <>
      <GroupCaption>应用更新</GroupCaption>
      <SectionCard>
        <SettingRow
          label="当前版本"
          control={(
            <span className={skin.secondary}>
              {snapshot
                ? `v${snapshot.appVersion}`
                : '…'}
            </span>
          )}
        />
        <SettingRow
          label="检查更新"
          control={phase === 'downloaded'
            ? (
                <Button
                  type="button"
                  disabled={installing}
                  onClick={() => void install()}
                >
                  <Power />
                  重启并安装
                </Button>
              )
            : (
                <Button
                  variant="ghost"
                  type="button"
                  disabled={busy}
                  onClick={() => void check()}
                >
                  <RefreshCw />
                  检查更新
                </Button>
              )}
        />
      </SectionCard>
    </>
  )
}

function showUpdateToast(snapshot: UpdaterSnapshot): void {
  if (snapshot.phase === 'checking') {
    toast.loading('正在检查更新…', { id: updateToastId })
    return
  }
  if (snapshot.phase === 'downloading') {
    const message = snapshot.total > 0
      ? `正在下载 v${snapshot.version}：${fmtBytes(snapshot.received)} / ${fmtBytes(snapshot.total)}`
      : `正在下载 v${snapshot.version}…`
    toast.loading(message, { id: updateToastId })
    return
  }
  if (snapshot.phase === 'downloaded') {
    toast.success(`v${snapshot.version} 已就绪，安装将退出应用并在完成后自动重启。`, { id: updateToastId })
    return
  }
  if (snapshot.error)
    toast.error(snapshot.error, { id: updateToastId })
}
