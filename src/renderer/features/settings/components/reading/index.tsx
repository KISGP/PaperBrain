/**
 * @description 设置页阅读分类：标注色板与默认批注卡行为。
 */

import { useApp } from '@renderer/app/hooks/useApp'
import SectionCard from '@renderer/components/ui/SectionCard'
import Switch from '@renderer/components/ui/Switch'
import AnnColors from '@renderer/features/settings/components/reading/AnnColors'
import { GroupCaption, SettingRow } from '@renderer/features/settings/ui'
import { emit } from '@renderer/lib/ipc'
import { logger } from '@renderer/lib/logger'
import { saveSetting } from '@renderer/lib/settings'
import { useQueryClient } from '@tanstack/react-query'

/**
 * @description 阅读分类：标注颜色与高亮批注卡默认行为。
 */
export default function ReadingSection() {
  const { settings } = useApp()
  const qc = useQueryClient()
  const savedDefault = settings.createAnnotationCardByDefault
  const createAnnotationCardByDefault = typeof savedDefault === 'boolean'
    ? savedDefault
    : true

  const toggleDefaultCard = async () => {
    const enabled = !createAnnotationCardByDefault
    if (!await saveSetting({ createAnnotationCardByDefault: enabled }))
      return
    void qc.invalidateQueries({
      queryKey: ['config'],
    })
    try {
      emit('annotation-card-default-changed', { enabled })
    }
    catch (error) {
      logger().error('[annotation-card-default-changed]', error instanceof Error
        ? error.stack
        : String(error))
    }
  }

  return (
    <>
      <GroupCaption>标注颜色</GroupCaption>
      <SectionCard>
        <AnnColors />
        <SettingRow
          label="默认创建批注卡"
          description="新建高亮或下划线时自动打开批注卡；关闭后仍可右键标记添加批注。"
          control={(
            <Switch
              checked={createAnnotationCardByDefault}
              label="默认创建批注卡"
              onChange={() => void toggleDefaultCard()}
            />
          )}
        />
      </SectionCard>
    </>
  )
}
