/**
 * @description 设置页通用分类：入库与附件行为、窗口关闭行为、引导页入口和 Zotero Connector 集成开关。
 */

import { useApp } from '@renderer/app/hooks/useApp'
import Welcome from '@renderer/app/Welcome'
import { Button } from '@renderer/components/ui/Button'
import { ModalPresence } from '@renderer/components/ui/ModalShell'
import SectionCard from '@renderer/components/ui/SectionCard'
import Switch from '@renderer/components/ui/Switch'
import { GroupCaption, SettingRow } from '@renderer/features/settings/ui'
import ConnectorSwitch, {
  connectorDescription,
  connectorLabel,
} from '@renderer/features/zotero/components/ConnectorSwitch'
import { saveSetting } from '@renderer/lib/settings'
import { useQueryClient } from '@tanstack/react-query'
import { Compass } from 'lucide-react'
import { useState } from 'react'

/**
 * @description 通用分类：入库与附件删除行为、托盘驻留设置、引导页入口与 Zotero Connector 集成。
 */
export default function GeneralPanel() {
  const { settings } = useApp()
  const qc = useQueryClient()
  const autoPdf = !!settings.autoDownloadPdf
  const deleteWarn = settings.attachmentDeleteWarn !== false
  const minimizeToTrayOnClose = settings.minimizeToTrayOnClose === true
  const [welcomeOpen, setWelcomeOpen] = useState(false)

  const save = async (patch: {
    autoDownloadPdf?: boolean
    attachmentDeleteWarn?: boolean
    minimizeToTrayOnClose?: boolean
  }) => {
    await saveSetting(patch)
    void qc.invalidateQueries({
      queryKey: ['config'],
    })
  }

  return (
    <>
      <GroupCaption>入库与附件</GroupCaption>
      <SectionCard>
        <SettingRow
          label="自动下载论文 PDF"
          control={(
            <Switch
              checked={autoPdf}
              label="自动下载论文 PDF"
              onChange={() => void save({ autoDownloadPdf: !autoPdf })}
            />
          )}
        />
        <SettingRow
          label="删除附件前提醒"
          control={(
            <Switch
              checked={deleteWarn}
              label="删除附件前提醒"
              onChange={() => void save({ attachmentDeleteWarn: !deleteWarn })}
            />
          )}
        />
      </SectionCard>
      <GroupCaption>窗口行为</GroupCaption>
      <SectionCard>
        <SettingRow
          label="关闭后最小化到托盘"
          description="关闭主窗口后将 PaperBrain 保留在系统托盘，可从托盘重新打开。"
          control={(
            <Switch
              checked={minimizeToTrayOnClose}
              label="关闭后最小化到托盘"
              onChange={() => void save({ minimizeToTrayOnClose: !minimizeToTrayOnClose })}
            />
          )}
        />
      </SectionCard>
      <GroupCaption>引导</GroupCaption>
      <SectionCard>
        <SettingRow
          label="打开引导"
          description="重新打开首次启动的引导页；可切换已有库或新建空库，换库不迁移数据，确认后自动重启生效。"
          control={(
            <Button
              variant="ghost"
              type="button"
              className="flex-none"
              onClick={() => setWelcomeOpen(true)}
            >
              <Compass />
              打开引导
            </Button>
          )}
        />
      </SectionCard>
      <GroupCaption>Zotero Connector</GroupCaption>
      <SectionCard>
        <SettingRow
          label={connectorLabel}
          description={connectorDescription}
          control={<ConnectorSwitch />}
        />
      </SectionCard>
      <ModalPresence>
        {welcomeOpen
          ? (
              <Welcome entry="settings" onStarted={() => setWelcomeOpen(false)} />
            )
          : null}
      </ModalPresence>
    </>
  )
}
