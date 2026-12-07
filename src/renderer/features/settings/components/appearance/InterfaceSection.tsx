/**
 * @description 设置页外观界面块：圆角面板、附件列表展开与列表布局。
 */

import { useApp } from '@renderer/app/hooks/useApp'
import SectionCard from '@renderer/components/ui/SectionCard'
import Segmented from '@renderer/components/ui/Segmented'
import Switch from '@renderer/components/ui/Switch'
import { GroupCaption, SettingRow } from '@renderer/features/settings/ui'
import { saveSetting } from '@renderer/lib/settings'
import { useUiStore } from '@renderer/store/store'
import { useQueryClient } from '@tanstack/react-query'

/**
 * @description 列表布局档位：表格 / 卡片。
 */
const LIST_LAYOUT_OPTIONS = [
  { label: '表格', value: 'table' },
  { label: '卡片', value: 'card' },
] as const

/**
 * @description 外观界面块：圆角面板、同时展开附件列表与列表布局。
 */
export default function InterfaceSection() {
  const { settings } = useApp()
  const qc = useQueryClient()
  const listLayout: 'table' | 'card'
    = settings.listLayout === 'card'
      ? 'card'
      : 'table'
  const listMultiExpand = settings.listMultiExpand !== false
  const roundedPanels = settings.roundedPanels === true

  // 列表布局：即时落库并刷新配置
  const saveListLayout = (v: 'table' | 'card') => {
    if (v === listLayout)
      return
    void saveSetting({ listLayout: v }).then(() =>
      void qc.invalidateQueries({
        queryKey: ['config'],
      }),
    )
  }

  const saveListMultiExpand = (v: boolean) => {
    if (v === listMultiExpand)
      return
    void saveSetting({ listMultiExpand: v }).then((ok) => {
      if (!ok)
        return
      if (!v)
        useUiStore.getState().clearPaperRows()
      void qc.invalidateQueries({
        queryKey: ['config'],
      })
    })
  }

  // 圆角面板：即时落库并刷新配置
  const saveRoundedPanels = (v: boolean) => {
    if (v === roundedPanels)
      return
    void saveSetting({ roundedPanels: v }).then(() =>
      void qc.invalidateQueries({
        queryKey: ['config'],
      }),
    )
  }

  return (
    <>
      <GroupCaption>界面</GroupCaption>
      <SectionCard>
        <SettingRow
          label="圆角面板"
          control={(
            <Switch
              checked={roundedPanels}
              label="圆角面板"
              onChange={() => saveRoundedPanels(!roundedPanels)}
            />
          )}
        />
        <SettingRow
          label="允许同时展开多篇附件列表"
          control={(
            <Switch
              checked={listMultiExpand}
              label="允许同时展开多篇附件列表"
              onChange={() => saveListMultiExpand(!listMultiExpand)}
            />
          )}
        />
        <SettingRow
          label="列表布局"
          control={(
            <Segmented
              label="列表布局"
              value={listLayout}
              options={LIST_LAYOUT_OPTIONS}
              onChange={saveListLayout}
            />
          )}
        />
      </SectionCard>
    </>
  )
}
