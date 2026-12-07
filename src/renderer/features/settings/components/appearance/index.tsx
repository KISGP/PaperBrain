/**
 * @description 设置页外观分类：配色、字体、界面、动效、侧边栏五个块的组装。
 */

import FontSection from '@renderer/features/settings/components/appearance/FontSection'
import InterfaceSection from '@renderer/features/settings/components/appearance/InterfaceSection'
import MotionSection from '@renderer/features/settings/components/appearance/MotionSection'
import SidebarSection from '@renderer/features/settings/components/appearance/SidebarSection'
import ThemeSection from '@renderer/features/settings/components/appearance/ThemeSection'

/**
 * @description 外观分类：界面字体、字号、主题与标注颜色。
 */
export default function AppearancePanel() {
  return (
    <>
      <ThemeSection />
      <FontSection />
      <InterfaceSection />
      <MotionSection />
      <SidebarSection />
    </>
  )
}
