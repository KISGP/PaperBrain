import { useApp } from '@renderer/app/hooks/useApp'
import Switch from '@renderer/components/ui/Switch'
import { useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import toast from 'react-hot-toast'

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
      await window.api.connectorSetEnabled(!enabled)
      void qc.invalidateQueries({
        queryKey: ['config'],
      })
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
