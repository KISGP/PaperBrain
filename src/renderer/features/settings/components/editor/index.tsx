import SectionCard from '@renderer/components/ui/SectionCard'
import Segmented from '@renderer/components/ui/Segmented'
import { type MdIndentWidth, readMdIndentWidth, writeMdIndentWidth } from '@renderer/features/markdown/lib/mdIndentPref'
import MdImagePasteCard from '@renderer/features/settings/components/editor/MdImagePaste'
import MdShortcutsCard from '@renderer/features/settings/components/editor/MdShortcuts'
import MdToolbarCard from '@renderer/features/settings/components/editor/MdToolbar'
import { GroupCaption, SettingRow } from '@renderer/features/settings/ui'
import { useState } from 'react'
import toast from 'react-hot-toast'

export default function EditorSection() {
  const [width, setWidth] = useState(readMdIndentWidth)
  return (
    <>
      <MdToolbarCard />
      <GroupCaption>缩进</GroupCaption>
      <SectionCard>
        <SettingRow
          label="缩进宽度"
          description="重新打开编辑器后生效。段首的 4 个空格或制表符可能被 Markdown 解析为代码块。"
          control={(
            <div className="w-60">
              <Segmented<MdIndentWidth>
                label="缩进宽度"
                value={width}
                options={[
                  { label: '2 个空格', value: 2 },
                  { label: '4 个空格', value: 4 },
                  { label: '制表符', value: 'tab' },
                ]}
                onChange={(next) => {
                  if (writeMdIndentWidth(next))
                    setWidth(next)
                  else toast.error('缩进宽度保存失败')
                }}
              />
            </div>
          )}
        />
      </SectionCard>
      <MdImagePasteCard />
      <MdShortcutsCard />
    </>
  )
}
