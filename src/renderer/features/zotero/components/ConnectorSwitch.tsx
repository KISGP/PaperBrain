import { useQueryClient } from '@tanstack/react-query'
// 集成设置：Zotero Connector 服务开关。
import { useState } from 'react'
import toast from 'react-hot-toast'
import { useApp } from '@/app/hooks/useApp'
import Switch from '@/components/ui/Switch'

export const connectorLabel = 'Zotero Connector'
export const connectorDescription = '允许官方 Zotero Connector 将文献保存到 PaperBrain。'

export default function ConnectorSwitch() {
  const { settings } = useApp()
  const qc = useQueryClient()
  const [busy, setBusy] = useState(false)
  const enabled = settings.zoteroConnectorEnabled !== false

  const toggle = async (): Promise<void> => {
    if (busy)
      return
    setBusy(true)
    try {
      const result = await window.api.connectorSetEnabled(!enabled)
      void qc.invalidateQueries({
        queryKey: ['config'],
      })
      if (result.error)
        toast.error('Zotero Connector 将在端口可用后自动启动')
    }
    catch (error) {
      toast.error(`Zotero Connector 设置失败：${String((error as Error)?.message ?? error)}`)
    }
    finally {
      setBusy(false)
    }
  }

  return <Switch checked={enabled} disabled={busy} label={connectorLabel} onChange={() => void toggle()} />
}
