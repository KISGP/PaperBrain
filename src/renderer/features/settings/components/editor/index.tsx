/**
 * @description 设置页 Markdown 分类：格式栏开关与快捷键表。
 */

import MdShortcutsCard from '@renderer/features/settings/components/editor/MdShortcuts'
import MdToolbarCard from '@renderer/features/settings/components/editor/MdToolbar'

/**
 * @description 编辑器分类：Markdown 工具栏与快捷键。
 */
export default function EditorSection() {
  return (
    <>
      <MdToolbarCard />
      <MdShortcutsCard />
    </>
  )
}
