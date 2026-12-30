/**
 * @description 设置页云文档分类：飞书 / 腾讯文档 / Google Drive 三个 provider 面板的聚合。
 */

import FeishuSettings from '@renderer/features/cloud-docs/feishu/FeishuSettings'
import GoogleDocsSettings from '@renderer/features/cloud-docs/google-docs/GoogleDocsSettings'
import TencentDocsSettings from '@renderer/features/cloud-docs/tencent-docs/TencentDocsSettings'
import { CLOUD_DOCS_NAV } from '@renderer/lib/sidebarNav'
import { index as skin } from '@renderer/themes/parts/settings'

/**
 * @description 云文档 provider 面板表：id 与面板组件对应，顺序跟随 CLOUD_DOCS_NAV。
 */
const CLOUD_DOCS_PANELS = {
  'feishu-docs': FeishuSettings,
  'tencent-docs': TencentDocsSettings,
  'google-docs': GoogleDocsSettings,
}

/**
 * @description 云文档分类：纵向排布全部 provider 面板，行挂 data-cloud-docs-provider 供跨窗定位滚动。
 */
export default function CloudDocsSettings() {
  return (
    <div className={skin.container10}>
      {CLOUD_DOCS_NAV.map(({ id, icon }) => {
        const ProviderPanel = CLOUD_DOCS_PANELS[id]
        return (
          <div key={id} data-cloud-docs-provider={id}>
            <ProviderPanel icon={icon} />
          </div>
        )
      })}
    </div>
  )
}
