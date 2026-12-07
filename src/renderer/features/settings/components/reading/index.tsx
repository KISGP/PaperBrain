/**
 * @description 设置页阅读分类：标注颜色色板与语义描述。
 */

import SectionCard from '@renderer/components/ui/SectionCard'
import AnnColors from '@renderer/features/settings/components/reading/AnnColors'
import { GroupCaption } from '@renderer/features/settings/ui'

/**
 * @description 阅读分类：标注颜色编辑。
 */
export default function ReadingSection() {
  return (
    <>
      <GroupCaption>标注颜色</GroupCaption>
      <SectionCard>
        <AnnColors />
      </SectionCard>
    </>
  )
}
