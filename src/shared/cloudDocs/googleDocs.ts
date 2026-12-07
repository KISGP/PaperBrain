/**
 * @description 本机 Google Docs 授权账号。
 */

export interface GoogleDocsConnection {
  /** Google Drive 账号显示名。 */
  name: string
  /** Google Drive 账号邮箱。 */
  email?: string
  /** 用户是否授权创建新的 Google Docs。 */
  canUpload: boolean
}

/**
 * @description Google Docs 连接状态及 OAuth 客户端配置状态。
 */
export interface GoogleDocsStatus {
  /** PaperBrain 是否已配置 Google 桌面端 OAuth Client ID。 */
  configured: boolean
  /** 当前设备保存的 Google 桌面端 OAuth Client ID。 */
  clientId: string
  /** 本机是否保存了 Google OAuth Client Secret。 */
  hasClientSecret: boolean
  /** 已授权的 Google 账号；未连接时为 null。 */
  connection: GoogleDocsConnection | null
}

/**
 * @description 判断字符串是否为可接受的 Google 桌面端 OAuth Client ID。
 * @param value 待校验的客户端标识。
 * @returns 符合 Google 客户端标识格式时返回 true。
 */
export function isGoogleOAuthClientId(value: string): boolean {
  return value.length <= 256 && /^[\w.-]+\.apps\.googleusercontent\.com$/.test(value)
}

/**
 * @description Google Drive 中的 Google Docs 文件条目。
 */
export interface GoogleDocsFile {
  /** Google Drive 文件标识。 */
  id: string
  /** 文档名称。 */
  name: string
  /** 最近修改时间。 */
  modifiedTime?: string
}

/**
 * @description Google Docs 列表分页结果。
 */
export interface GoogleDocsFilePage {
  /** 当前页文档。 */
  files: GoogleDocsFile[]
  /** 下一页查询令牌。 */
  nextPageToken?: string
  /** Google Drive 是否未能搜索全部共享云端硬盘。 */
  incompleteSearch: boolean
}

/**
 * @description 断开 Google Docs 后的远端授权撤销结果。
 */
export interface GoogleDocsDisconnectResult {
  /** Google 是否确认撤销授权令牌。 */
  revoked: boolean
}
