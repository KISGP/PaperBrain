/**
 * @description 腾讯文档 MCP 的本机连接状态。
 */

export interface TencentDocsStatus {
  /** 本机是否保存了可解密的 MCP Token。 */
  connected: boolean
  /** 当前设备是否有待确认的 MCP 浏览器授权。 */
  authorizing: boolean
}

/**
 * @description 腾讯文档空间中的文件或文件夹。
 */
export interface TencentDocsEntry {
  /** 文档或文件夹标识。 */
  id: string
  /** 文档或文件夹标题。 */
  title: string
  /** 是否为文件夹。 */
  isFolder: boolean
  /** 腾讯文档页面地址。 */
  url?: string
}

/**
 * @description 腾讯文档文件夹中的一页节点。
 */
export interface TencentDocsPage {
  /** 当前页文件夹和文档。 */
  entries: TencentDocsEntry[]
  /** 下一页起始位置。 */
  nextStart?: number
}
