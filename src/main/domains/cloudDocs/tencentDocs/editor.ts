import type { EditorTabs } from '@main/infra/editorTabs'
import type { Session, WebContents, WebPreferences } from 'electron'
import { CLOUD_DOCS_PROVIDER } from '@shared/cloudDocs/provider'
import { EXTERNAL_TAB_ICON } from '@shared/readerTabs'
import { session, WebContentsView } from 'electron'

const PAGE_ORIGIN = 'https://docs.qq.com'
const PARTITION = 'persist:tencent-docs-editor'
const LOGIN_ORIGINS = new Set([
  PAGE_ORIGIN,
  'https://graph.qq.com',
  'https://ssl.ptlogin2.qq.com',
  'https://xui.ptlogin2.qq.com',
  'https://open.weixin.qq.com',
])
const WEB_PREFERENCES = {
  sandbox: true,
  contextIsolation: true,
  nodeIntegration: false,
  webviewTag: false,
} satisfies WebPreferences
let editorSession: Session | undefined
let clearingSession: Promise<void> | undefined

/**
 * @description 仅允许腾讯文档与扫码登录站点成为编辑视图或弹窗的主页面。
 */
function isEditorNavigation(address: string): boolean {
  const url = URL.parse(address)
  return url !== null && !url.username && !url.password && LOGIN_ORIGINS.has(url.origin)
}

/**
 * @description 限制远程编辑器及登录弹窗的页面导航。
 */
function restrictContents(contents: WebContents, isolatedSession: Session): void {
  contents.on('will-navigate', (event) => {
    if (!isEditorNavigation(event.url))
      event.preventDefault()
  })
  contents.on('will-redirect', (event) => {
    if (event.isMainFrame && !isEditorNavigation(event.url))
      event.preventDefault()
  })
  contents.setWindowOpenHandler(({ url }) => {
    if (url !== 'about:blank' && !isEditorNavigation(url))
      return { action: 'deny' }
    return {
      action: 'allow',
      overrideBrowserWindowOptions: {
        webPreferences: { ...WEB_PREFERENCES, session: isolatedSession },
      },
    }
  })
  contents.on('did-create-window', child => restrictContents(child.webContents, isolatedSession))
}

/**
 * @description 创建使用独立持久会话的腾讯文档编辑视图。
 * @remarks 网页登录态由 Chromium 保存在本机，所有腾讯文档编辑标签共享。
 */
function createTencentEditor(): WebContentsView {
  if (clearingSession)
    throw new Error('正在清除腾讯文档登录状态，请稍后重试。')
  if (!editorSession) {
    editorSession = session.fromPartition(PARTITION, { cache: false })
    editorSession.setPermissionCheckHandler((_contents, permission, origin) =>
      permission === 'clipboard-sanitized-write' && origin === PAGE_ORIGIN)
    editorSession.setPermissionRequestHandler((_contents, permission, callback, details) =>
      callback(permission === 'clipboard-sanitized-write' && URL.parse(details.requestingUrl)?.origin === PAGE_ORIGIN))
  }
  const view = new WebContentsView({
    webPreferences: { ...WEB_PREFERENCES, session: editorSession },
  })
  restrictContents(view.webContents, editorSession)
  return view
}

/**
 * @description 在阅读标签中加载腾讯文档网页，并按文件标识复用标签。
 * @remarks 编辑页地址由 IPC 入口校验。
 */
export function openTencentDocsEditor(tabs: EditorTabs, fileId: string, url: string, title: string): Promise<void> {
  return tabs.open({
    group: CLOUD_DOCS_PROVIDER.tencent,
    key: fileId,
    title,
    iconId: EXTERNAL_TAB_ICON.tencent,
    createView: createTencentEditor,
    initialize: async (view, signal) => {
      try {
        await view.webContents.loadURL(url)
      }
      catch (error) {
        throw new Error('无法在阅读窗口加载腾讯文档。', { cause: error })
      }
      signal.throwIfAborted()
    },
  })
}

/**
 * @description 关闭腾讯文档编辑标签并清除持久会话的 Cookie 和站点数据。
 */
export async function closeTencentDocsEditors(tabs: EditorTabs): Promise<void> {
  tabs.closeGroup(CLOUD_DOCS_PROVIDER.tencent)
  const isolatedSession = editorSession ?? session.fromPartition(PARTITION, { cache: false })
  clearingSession ??= isolatedSession.clearStorageData().then(() => isolatedSession.cookies.flushStore()).finally(() => {
    clearingSession = undefined
  })
  await clearingSession
}
