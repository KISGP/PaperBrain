import { type Cmd } from '@main/app/backend'
import { closeFeishuEditors, openFeishuEditor } from '@main/domains/cloudDocs/feishu/editor'
import { cancelConnect, connect, connectionStatus, createDocument, createFolder, disconnect, importMarkdown, listFiles, listWikiNodes, listWikiSpaces, manageFile, openRegistration, registrationStatus, searchDocuments } from '@main/domains/cloudDocs/feishu/service'
import { type FeishuFileAction } from '@shared/cloudDocs/feishu'

let disconnecting = false

/**
 * @description 校验跨进程传入的文本字段。
 */
function readText(value: unknown, label: string, max: number): string {
  if (typeof value !== 'string' || !value.trim() || value.length > max)
    throw new Error(`${label}无效。`)
  return value.trim()
}

/**
 * @description 校验可选的飞书文件夹标识或分页标记。
 */
function optionalText(value: unknown, label: string): string | undefined {
  return value == null
    ? undefined
    : readText(value, label, 2048)
}

/**
 * @description 校验需要保留原始空白的内容文本。
 */
function readBodyText(value: unknown, label: string, max: number): string {
  if (typeof value !== 'string' || !value.trim() || value.length > max)
    throw new Error(`${label}无效。`)
  return value
}

/**
 * @description 校验云盘文件管理操作。
 */
function readFileAction(value: Record<string, unknown>): FeishuFileAction {
  if (value.action === 'rename') {
    return {
      action: 'rename',
      name: readText(value.name, '文件名称', 200),
    }
  }
  if (value.action === 'copy') {
    return {
      action: 'copy',
      name: readText(value.name, '文件名称', 200),
      folder: optionalText(value.folder, '目标文件夹'),
    }
  }
  if (value.action === 'move') {
    return {
      action: 'move',
      folder: optionalText(value.folder, '目标文件夹'),
    }
  }
  if (value.action === 'delete')
    return { action: 'delete' }
  throw new Error('云盘操作无效。')
}

/**
 * @description 飞书连接、云盘和编辑器命令。
 */
export const commands: Record<string, Cmd> = {
  feishu_status: d => connectionStatus(d.core),
  feishu_register: (d, a) => {
    if (disconnecting)
      throw new Error('正在退出飞书账号，请稍后重试。')
    if (a.useBrowser !== undefined && typeof a.useBrowser !== 'boolean')
      throw new TypeError('飞书授权方式无效。')
    return connect(d.core, a.useBrowser)
  },
  feishu_registration_status: d => registrationStatus(d.core),
  feishu_open_registration: () => openRegistration(),
  feishu_cancel_connect: () => cancelConnect(),
  feishu_disconnect: async (d, a) => {
    if (a.forgetApplication !== undefined && typeof a.forgetApplication !== 'boolean')
      throw new TypeError('飞书凭证清除选项无效。')
    if (disconnecting)
      throw new Error('正在退出飞书账号，请稍后重试。')
    disconnecting = true
    try {
      cancelConnect()
      await closeFeishuEditors(d.editorTabs)
      return await disconnect(d.core, a.forgetApplication)
    }
    finally {
      disconnecting = false
    }
  },
  feishu_list: (d, a) => listFiles(d.core, optionalText(a.folder, '文件夹'), optionalText(a.page, '分页标记')),
  feishu_create: (d, a) => createDocument(d.core, readText(a.title, '文档名称', 100), optionalText(a.folder, '文件夹')),
  feishu_folder_create: (d, a) => createFolder(d.core, readText(a.name, '文件夹名称', 100), optionalText(a.folder, '父文件夹')),
  feishu_search: (d, a) => searchDocuments(d.core, readText(a.query, '搜索内容', 200)),
  feishu_markdown_import: (d, a) => importMarkdown(
    d.core,
    readText(a.title, '文档名称', 100),
    readBodyText(a.markdown, 'Markdown 内容', 2_000_000),
    optionalText(a.folder, '文件夹'),
  ),
  feishu_file_action: (d, a) => manageFile(
    d.core,
    readText(a.token, '文件标识', 256),
    readText(a.type, '文件类型', 32),
    readFileAction(a),
  ),
  feishu_wiki_spaces: (d, a) => listWikiSpaces(d.core, optionalText(a.page, '分页标记')),
  feishu_wiki_nodes: (d, a) => listWikiNodes(
    d.core,
    readText(a.spaceId, '知识空间标识', 128),
    optionalText(a.parentNodeToken, '父节点'),
    optionalText(a.page, '分页标记'),
  ),
  feishu_open_editor: (d, a) => {
    if (disconnecting)
      throw new Error('正在退出飞书账号，请稍后重试。')
    if (a.type !== 'doc' && a.type !== 'docx')
      throw new Error('请选择飞书文档。')
    return openFeishuEditor(d.editorTabs, d.core, readText(a.token, '文档标识', 128), a.type, readText(a.title, '文档名称', 256))
  },
}
