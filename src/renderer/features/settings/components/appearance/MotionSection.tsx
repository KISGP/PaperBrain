/**
 * @description 设置页外观动效块：界面动效档位。
 */

import { useApp } from '@renderer/app/hooks/useApp'
import SectionCard from '@renderer/components/ui/SectionCard'
import Segmented from '@renderer/components/ui/Segmented'
import { GroupCaption, SettingRow } from '@renderer/features/settings/ui'
import { broadcastUiMotion } from '@renderer/lib/motion'
import { saveSetting } from '@renderer/lib/settings'
import { normalizeUiMotion, UI_MOTION, type UiMotionSetting } from '@shared/lib/settingsMeta'

const motionLabels = { system: '跟随系统', full: '始终开启', reduce: '减少动效' } as const
const UI_MOTION_OPTIONS = UI_MOTION.options.map(value => ({ label: motionLabels[value], value }))

/**
 * @description 外观动效块：界面动效档位选择。
 */
export default function MotionSection() {
  const { settings } = useApp()
  const uiMotion = normalizeUiMotion(settings.uiMotion)

  const saveUiMotion = (v: UiMotionSetting) => {
    if (v === uiMotion)
      return
    void saveSetting({ uiMotion: v })
    broadcastUiMotion(v)
  }

  return (
    <>
      <GroupCaption>动效</GroupCaption>
      <SectionCard>
        <SettingRow
          label="界面动效"
          control={(
            <Segmented
              label="界面动效"
              value={uiMotion}
              options={UI_MOTION_OPTIONS}
              onChange={saveUiMotion}
            />
          )}
        />
      </SectionCard>
    </>
  )
}
