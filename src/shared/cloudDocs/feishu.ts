/**
 * @description 飞书自建应用需登记的本机授权回调。
 */

export const FEISHU_REDIRECT_URI = 'http://127.0.0.1:45001/feishu/oauth/callback'

/**
 * @description 允许写入新版飞书文档正文的用户权限。
 */
export const FEISHU_DOCUMENT_WRITE_SCOPE = 'docx:document:write_only'

/**
 * @description 云盘浏览、文档创建与编辑及令牌续期所需的用户权限。
 */
export const FEISHU_SCOPES = [
  'drive:drive',
  'wiki:wiki:readonly',
  'docx:document:create',
  FEISHU_DOCUMENT_WRITE_SCOPE,
  'offline_access',
] as const

/**
 * @description 本机飞书连接的公开状态。
 */
export interface FeishuConnection {
  /** 已授权应用的 App ID。 */
  appId: string
  /** 授权账号的显示名称。 */
  name: string
  /** 用户令牌是否包含新版文档写入权限。 */
  canImportMarkdown: boolean
}

/**
 * @description 飞书扫码连接当前展示的确认步骤。
 */
export interface FeishuRegistrationStatus {
  /** 本机是否已取得应用凭证并可继续授权。 */
  hasApplication: boolean
  /** 当前等待用户完成的步骤。 */
  step?: 'create' | 'authorize'
  /** 飞书返回的短期确认链接。 */
  url?: string
  /** 飞书确认链接的过期时间戳，单位毫秒。 */
  expiresAt?: number
  /** 确认页未携带设备代码时需填写的用户代码。 */
  userCode?: string
}

/**
 * @description 云盘文件夹或文档条目。
 */
export interface FeishuFile {
  /** 飞书资源标识。 */
  token: string
  /** 文件名称。 */
  name: string
  /** 飞书返回的文件类型。 */
  type: string
  /** 飞书文档地址。 */
  url?: string
  /** 创建时间的毫秒时间戳。 */
  createdAt?: number
  /** 最近修改时间的毫秒时间戳。 */
  modifiedAt?: number
  /** 文件所有者标识。 */
  ownerId?: string
}

/**
 * @description 云盘文件夹的一页结果。
 */
export interface FeishuFilePage {
  /** 文件夹当前页条目。 */
  files: FeishuFile[]
  /** 有更多条目时返回的分页标记。 */
  nextPage?: string
}

/**
 * @description 飞书云盘移动接口接受的文件类型。
 */
const FEISHU_MOVABLE_FILE_TYPES = [
  'file',
  'docx',
  'bitable',
  'doc',
  'sheet',
  'mindnote',
  'folder',
  'slides',
] as const

/**
 * @description 判断飞书文件类型是否支持移动。
 */
export function isFeishuMovableFileType(type: string): type is (typeof FEISHU_MOVABLE_FILE_TYPES)[number] {
  return (FEISHU_MOVABLE_FILE_TYPES as readonly string[]).includes(type)
}

/**
 * @description 云盘文件管理操作的参数。
 */
export type FeishuFileAction
  = | { action: 'rename', name: string }
    | { action: 'copy', name: string, folder?: string }
    | { action: 'move', folder?: string }
    | { action: 'delete' }

/**
 * @description 云盘操作是否仍在飞书后台执行。
 */
export interface FeishuFileActionResult {
  /** 文件夹操作仍在飞书后台执行时为 true。 */
  pending: boolean
}

/**
 * @description 飞书通讯录中的用户。
 */
export interface FeishuUser {
  /** 用户 Open ID。 */
  openId: string
  /** 用户显示名称。 */
  name: string
}

/**
 * @description 飞书知识空间。
 */
export interface FeishuWikiSpace {
  /** 知识空间标识。 */
  spaceId: string
  /** 知识空间名称。 */
  name: string
  /** 知识空间描述。 */
  description?: string
}

/**
 * @description 飞书知识空间的一页结果。
 */
export interface FeishuWikiSpacePage {
  /** 当前页知识空间。 */
  spaces: FeishuWikiSpace[]
  /** 有下一页时返回的分页标记。 */
  nextPage?: string
}

/**
 * @description 飞书知识库中的挂载节点。
 */
export interface FeishuWikiNode {
  /** 知识库节点标识。 */
  nodeToken: string
  /** 节点下实际云文档资源标识。 */
  objectToken: string
  /** 实际云文档资源类型。 */
  objectType: string
  /** 节点标题。 */
  title: string
  /** 节点类型。 */
  nodeType: string
  /** 是否含有子节点。 */
  hasChild: boolean
  /** 父节点标识。 */
  parentNodeToken?: string
  /** 节点最近编辑时间戳。 */
  modifiedAt?: number
}

/**
 * @description 知识库节点的一页结果。
 */
export interface FeishuWikiNodePage {
  /** 当前页节点。 */
  nodes: FeishuWikiNode[]
  /** 有下一页时返回的分页标记。 */
  nextPage?: string
}

/**
 * @description 飞书文档搜索结果。
 */
export interface FeishuSearchPage {
  /** 当前页可打开的文档。 */
  files: FeishuFile[]
  /** 搜索到的文档总数。 */
  total: number
}

/**
 * @description 飞书网页组件的一次性鉴权参数。
 */
export interface FeishuComponentAuth {
  /** 已授权应用的 App ID。 */
  appId: string
  /** 与用户令牌绑定的用户标识。 */
  openId: string
  /** 鉴权页面地址，不含查询参数和片段。 */
  url: string
  /** Unix 时间戳，单位毫秒。 */
  timestamp: number
  /** 本次签名的随机串。 */
  nonceStr: string
  /** 飞书组件签名。 */
  signature: string
}
