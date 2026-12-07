/**
 * @description 设置页外观动效块：界面动效档位。
 */

import { useApp } from '@renderer/app/hooks/useApp'
import SectionCard from '@renderer/components/ui/SectionCard'
import Segmented from '@renderer/components/ui/Segmented'
import { GroupCaption, SettingRow } from '@renderer/features/settings/ui'
import { broadcastUiMotion, normalizeUiMotion } from '@renderer/lib/motion'
import { saveSetting } from '@renderer/lib/settings'
import { type UiMotionSetting } from '@shared/types'
import { useQueryClient } from '@tanstack/react-query'

/**
 * @description 界面动效档位。
 */
const UI_MOTION_OPTIONS = [
  { label: '跟随系统', value: 'system' },
  { label: '始终开启', value: 'full' },
  { label: '减少动效', value: 'reduce' },
] as const satisfies ReadonlyArray<{ label: string, value: UiMotionSetting }>

/**
 * @description 外观动效块：界面动效档位选择。
 */
export default function MotionSection() {
  const { settings } = useApp()
  const qc = useQueryClient()
  const uiMotion = normalizeUiMotion(settings.uiMotion)

  const saveUiMotion = (v: UiMotionSetting) => {
    if (v === uiMotion)
      return
    void saveSetting({ uiMotion: v }).then(() =>
      void qc.invalidateQueries({
        queryKey: ['config'],
      }),
    )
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
