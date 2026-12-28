/**
 * @description 设置页「格式栏常驻」卡片：md 编辑器工具栏是否吸顶常驻（localStorage 偏好，与编辑器内图钉钮双写同源；
 * 改动对新打开的编辑器生效）。
 */

import SectionCard from '@renderer/components/ui/SectionCard'
import Switch from '@renderer/components/ui/Switch'
import {
  readMdToolbarPinned,
  writeMdToolbarPinned,
} from '@renderer/features/markdown/lib/mdToolbarPref'
import { GroupCaption, SettingRow } from '@renderer/features/settings/ui'
import { useState } from 'react'

export default function MdToolbarCard() {
  const [pinned, setPinned] = useState(readMdToolbarPinned)
  return (
    <>
      <GroupCaption>Markdown 工具栏</GroupCaption>
      <SectionCard>
        <SettingRow
          label="工具栏常驻"
          control={(
            <Switch
              checked={pinned}
              label="工具栏常驻"
              onChange={() => {
                const next = !pinned
                setPinned(next)
                writeMdToolbarPinned(next)
              }}
            />
          )}
        />
      </SectionCard>
    </>
  )
}
