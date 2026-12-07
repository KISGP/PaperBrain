import { type ExternalTabIcon } from '@shared/readerTabs'
import { type WebContents, type WebContentsView } from 'electron'

/**
 * @description 外部编辑器标签的标识、展示信息与视图生命周期回调。
 */
export interface EditorTabOptions {
  group: string
  key: string
  title: string
  iconId: ExternalTabIcon
  createView: () => WebContentsView
  // 初始化完成即表示编辑器可用。关闭标签时会中止信号。
  initialize: (view: WebContentsView, signal: AbortSignal) => Promise<void>
}

/**
 * @description 业务域经装配层取得的编辑器标签端口。
 */
export interface EditorTabs {
  // 同一组内的同键请求共用初始化结果。
  open: (options: EditorTabOptions) => Promise<void>
  // 返回本次发起关闭的视图内容，供清理站点数据的调用方等待销毁。
  closeGroup: (group: string) => ReadonlySet<WebContents>
}
