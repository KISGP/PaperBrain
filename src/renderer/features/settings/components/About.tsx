/**
 * @description 设置页「关于」卡：当前版本、检查更新与静默安装。
 * 状态以 updater-state 事件推送为准（主进程状态机），快照查询仅做挂载初值。
 */

import type { UpdaterSnapshot } from '@shared/updater'
import type { ReactNode } from 'react'
import { Button } from '@renderer/components/ui/Button'
import SectionCard from '@renderer/components/ui/SectionCard'
import { GroupCaption, SettingRow } from '@renderer/features/settings/ui'
import { fmtBytes } from '@renderer/lib/format'
import { listen } from '@renderer/lib/ipc'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Power, RefreshCw } from 'lucide-react'
import { useEffect, useState } from 'react'

const queryKey = ['updater-status']

export default function AboutCard() {
  const qc = useQueryClient()
  const statusQuery = useQuery({
    queryKey,
    queryFn: () => window.api.updaterStatus(),
  })
  const [justChecked, setJustChecked] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)
  const [checking, setChecking] = useState(false)
  const [installing, setInstalling] = useState(false)
  const snapshot = statusQuery.data

  useEffect(
    () =>
      listen('updater-state', ({ payload }) => {
        qc.setQueryData(queryKey, payload)
        if (payload.phase !== 'idle')
          setJustChecked(false)
      }),
    [qc],
  )

  const check = async () => {
    setChecking(true)
    setJustChecked(false)
    setActionError(null)
    try {
      const s = await window.api.updaterCheck()
      qc.setQueryData(queryKey, s)
      if (s.phase === 'idle' && !s.error)
        setJustChecked(true)
    }
    catch (error) {
      setActionError(error instanceof Error
        ? error.message
        : String(error))
    }
    finally {
      setChecking(false)
    }
  }

  const install = async () => {
    setInstalling(true)
    setActionError(null)
    try {
      await window.api.updaterInstall()
    }
    catch (error) {
      setInstalling(false)
      setActionError(error instanceof Error
        ? error.message
        : String(error))
    }
  }

  const phase = snapshot?.phase ?? 'idle'
  const busy = checking || phase === 'checking' || phase === 'downloading'
  const note = buildNote(snapshot, justChecked, actionError)

  return (
    <>
      <GroupCaption>应用更新</GroupCaption>
      <SectionCard>
        <SettingRow
          label="当前版本"
          control={(
            <span className="text-md text-muted">
              {snapshot
                ? `v${snapshot.appVersion}`
                : '…'}
            </span>
          )}
        />
        <SettingRow
          label="检查更新"
          description="每次启动约 30 秒后自动检查一次；发现新版本自动在后台下载，可随时手动检查。"
          note={note}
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

/**
 * @description 检查更新行的即时反馈文案：动作错误 → 流程状态 → 上次检查结论 → 默认说明。
 */
function buildNote(
  snapshot: UpdaterSnapshot | undefined,
  justChecked: boolean,
  actionError: string | null,
): ReactNode {
  if (actionError)
    return <span className="text-danger-text">{actionError}</span>
  if (!snapshot)
    return null
  if (snapshot.phase === 'checking')
    return '正在检查更新…'
  if (snapshot.phase === 'downloading') {
    return snapshot.total > 0
      ? `正在下载 v${snapshot.version}：${fmtBytes(snapshot.received)} / ${fmtBytes(snapshot.total)}`
      : `正在下载 v${snapshot.version}…`
  }
  if (snapshot.phase === 'downloaded')
    return `v${snapshot.version} 已就绪，安装将退出应用并在完成后自动重启。`
  if (snapshot.error)
    return <span className="text-danger-text">{snapshot.error}</span>
  if (justChecked)
    return '已是最新版本'
  return null
}
