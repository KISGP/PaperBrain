import type { Core } from '@main/infra/core'
import type { EditorTabs } from '@main/infra/editorTabs'
import type { WebContents } from 'electron'
import { once } from 'node:events'
import { getFeishuEditorUrl } from '@main/domains/cloudDocs/feishu/editorHost'
import { componentAuth } from '@main/domains/cloudDocs/feishu/service'
import { applyRendererProxy } from '@main/infra/proxy'
import { CLOUD_DOCS_PROVIDER } from '@shared/cloudDocs/provider'
import { EXTERNAL_TAB_ICON } from '@shared/readerTabs'
import { session, WebContentsView } from 'electron'

const PARTITION = 'persist:feishu-editor'
const editorContents = new Set<WebContents>()

/**
 * @description 创建隔离的飞书编辑视图，限定顶层页面为组件宿主页。
 */
function createEditorView(): WebContentsView {
  const view = new WebContentsView({
    webPreferences: {
      session: session.fromPartition(PARTITION),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  })
  const { webContents } = view
  editorContents.add(webContents)
  webContents.once('destroyed', () => editorContents.delete(webContents))
  webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  webContents.on('will-navigate', event => event.preventDefault())
  webContents.on('will-redirect', (event) => {
    if (event.isMainFrame)
      event.preventDefault()
  })
  return view
}

/**
 * @description 在阅读标签中挂载飞书文档组件。
 * @remarks 组件签名绑定视图加载后的实际地址，仅在挂载成功后显示视图。
 */
export function openFeishuEditor(tabs: EditorTabs, core: Core, token: string, type: 'doc' | 'docx', title: string): Promise<void> {
  return tabs.open({
    group: CLOUD_DOCS_PROVIDER.feishu,
    key: `${type}:${token}`,
    title,
    iconId: EXTERNAL_TAB_ICON.feishu,
    createView: createEditorView,
    initialize: async (view, signal) => {
      const { webContents } = view
      await applyRendererProxy(webContents.session)
      signal.throwIfAborted()
      const editorUrl = await getFeishuEditorUrl()
      signal.throwIfAborted()
      await webContents.loadURL(editorUrl).catch((error: unknown) => {
        throw new Error('无法加载飞书编辑器页面，请重试。', { cause: error })
      })
      signal.throwIfAborted()
      const componentUrl = webContents.getURL()
      if (componentUrl !== editorUrl)
        throw new Error('飞书编辑器页面地址异常，请重新打开文档。')
      const setup = await componentAuth(core, componentUrl, token, type)
      signal.throwIfAborted()
      const result: unknown = await webContents.executeJavaScript(
        `window.mountFeishuEditor?.(${JSON.stringify(setup)}) ?? '无法初始化飞书编辑器页面，请重试。'`,
      )
      signal.throwIfAborted()
      if (typeof result === 'string' && result)
        throw new Error(result)
    },
  })
}

/**
 * @description 关闭飞书编辑标签，等待视图销毁后清除持久会话的站点数据。
 * @remarks 五秒内未销毁时返回错误，以便重试清理。
 */
export async function closeFeishuEditors(tabs: EditorTabs): Promise<void> {
  try {
    const closing = tabs.closeGroup(CLOUD_DOCS_PROVIDER.feishu)
    for (const contents of editorContents) {
      // 已移出标签栏的视图也可能仍在等待 Chromium 销毁。
      if (!closing.has(contents) && !contents.isDestroyed())
        contents.close()
    }
    const signal = AbortSignal.timeout(5000)
    await Promise.all(Array.from(editorContents, contents => once(contents, 'destroyed', { signal })))
    const editorSession = session.fromPartition(PARTITION)
    await editorSession.clearData()
    await editorSession.cookies.flushStore()
  }
  catch (error) {
    throw new Error('无法清除本机飞书编辑器站点数据，请重试。', { cause: error })
  }
}
