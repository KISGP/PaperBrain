/**
 * @description 设置页外观界面块：圆角面板、附件列表展开与列表布局。
 */

import { useApp } from '@renderer/app/hooks/useApp'
import SectionCard from '@renderer/components/ui/SectionCard'
import Segmented from '@renderer/components/ui/Segmented'
import Switch from '@renderer/components/ui/Switch'
import { LIST_LAYOUT_OPTIONS, type ListLayout, listLayoutOf } from '@renderer/features/papers/lib/listLayout'
import { GroupCaption, SettingRow } from '@renderer/features/settings/ui'
import { saveSetting } from '@renderer/lib/settings'
import { useUiStore } from '@renderer/store/store'
import { useThemeLayout } from '@renderer/themes/layout'

/**
 * @description 外观界面块：圆角面板、同时展开附件列表与列表布局。
 */
export default function InterfaceSection() {
  const { settings } = useApp()
  const listLayout = listLayoutOf(settings.listLayout)
  const gridCover3d = settings.gridCover3d === true
  const listMultiExpand = settings.listMultiExpand !== false
  const { configurablePanels } = useThemeLayout()
  const roundedPanels = settings.roundedPanels === true

  // 列表布局：即时落库并刷新配置
  const saveListLayout = (v: ListLayout) => {
    if (v === listLayout)
      return
    void saveSetting({ listLayout: v })
  }

  const saveListMultiExpand = (v: boolean) => {
    if (v === listMultiExpand)
      return
    void saveSetting({ listMultiExpand: v }).then((ok) => {
      if (!ok)
        return
      if (!v)
        useUiStore.getState().clearPaperRows()
    })
  }

  // 圆角面板：即时落库并刷新配置
  const saveRoundedPanels = (v: boolean) => {
    if (v === roundedPanels)
      return
    void saveSetting({ roundedPanels: v })
  }

  return (
    <>
      <GroupCaption>界面</GroupCaption>
      <SectionCard>
        {configurablePanels && (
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
        )}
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
        {listLayout === 'grid' && (
          <SettingRow
            label="3D 效果"
            description="悬停时封面随指针倾斜。单击封面翻面后可打开附件，单击标题选中论文。开启后不再双击打开附件。"
            control={(
              <Switch
                checked={gridCover3d}
                label="3D 效果"
                onChange={() => void saveSetting({ gridCover3d: !gridCover3d })}
              />
            )}
          />
        )}
      </SectionCard>
    </>
  )
}
