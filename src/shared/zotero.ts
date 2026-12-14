import { type CaptureAttachment, type PaperMeta } from '@shared/types'

/**
 * @description Zotero 扫描条目的清洗元数据（扫描 worker 产出、导入合并与渲染层字段取舍共用）。
 */
export interface ZoteroScanMeta {
  /** 清洗截断后的标题。 */
  title: string
  /** 作者展示名清单。 */
  authors: string[]
  /** 出版年；未解析到为 null。 */
  year: number | null
  /** 出版月 1–12；未解析到为 null。 */
  month: number | null
  /** 出版日 1–31；未解析到为 null。 */
  day: number | null
  /** 出处（期刊/会议/书题等，清洗截断）。 */
  venue: string
  /** 摘要（清洗截断）。 */
  abstract: string
  /** 规范化 DOI；无则空串。 */
  doi: string
  /** 规范化 arXiv ID；无则空串。 */
  arxivId: string
  /** 条目链接（清洗截断）。 */
  url: string
  /** 卷。 */
  volume: string
  /** 期。 */
  issue: string
  /** 页码。 */
  pages: string
}

/**
 * @description Zotero 导入重复字段取舍支持的字段清单（渲染层选择 UI 与导入合并共用）。
 */
export const ZOTERO_MERGE_FIELDS = [
  'title',
  'authors',
  'year',
  'month',
  'venue',
  'abstract',
  'doi',
  'url',
  'volume',
  'issue',
  'pages',
] as const

/**
 * @description Zotero 文库扫描结果与可选附件。
 */
export interface ZoteroScanResult {
  /** 扫描结果的总批数。 */
  batchCount: number
  scanId: string
  directory: string
  attachmentCount: number
  papers: Array<{
    id: string
    itemType: string
    metadata: ZoteroScanMeta
    tags: string[]
    attachments: Array<{ path: string, size: number }>
    duplicate: null | { id: string, title: string | null, match: 'doi' | 'title', fields: Record<string, unknown> }
  }>
}

/**
 * @description Zotero 文献导入选择与重复字段决策。
 */
export interface ZoteroSelection { id: string, files: string[], fields?: Record<string, 'library' | 'zotero'>, asNew?: boolean }

/**
 * @description Zotero 文库导入汇总。
 */
export interface ZoteroImportResult { imported: number, merged: number, skipped: number, failed: number, files: number, paperIds: string[], errors: string[] }

/**
 * @description Connector 的启用设置与监听状态。
 */
export interface ZoteroConnectorStatus { enabled: boolean, running: boolean }

/**
 * @description Connector 绑定失败事件；载荷为空时清除提示。
 */
export const ZOTERO_CONNECTOR_BIND_FAILURE_EVENT = 'zotero-connector-bind-failure'

/**
 * @description 主窗口订阅绑定失败事件后请求补发当前状态。
 */
export const ZOTERO_CONNECTOR_READY_EVENT = 'zotero-connector-ready'

/**
 * @description Connector 监听失败及对应的自动重试状态。
 */
export interface ZoteroConnectorBindFailure {
  /** 尝试监听的本地地址。 */
  address: string
  /** 尝试监听的端口。 */
  port: number
  /** 操作系统错误码；无错误码时为空。 */
  code: string | null
  /** 自动重试安排或结束原因。 */
  retry: { state: 'scheduled', delayMs: number, limit: number } | { state: 'exhausted' | 'skipped' }
}

/**
 * @description Zotero 导入与 Connector 的跨进程接口。
 */
export interface ZoteroApi {
  /**
   * @description 查询标准 Zotero 数据目录是否包含本地数据库。
   * @returns 可用目录；未找到时为空字符串。
   */
  zoteroDefaultDirectory: () => Promise<{ path: string }>
  /**
   * @description 选择 Zotero 数据目录。
   * @returns 是否取消及选择的目录。
   */
  zoteroPickDirectory: () => Promise<{ canceled: boolean, path: string }>
  /**
   * @description 只读扫描 Zotero 文库，返回文献、重复项与附件清单。
   * @param directory Zotero 数据目录。
   * @returns 扫描令牌及文献摘要。
   */
  zoteroScan: (directory: string) => Promise<ZoteroScanResult>
  /** 读取指定批次的文献。 */
  zoteroScanPage: (scanId: string, page: number) => Promise<ZoteroScanResult['papers']>
  /**
   * @description 导入已扫描文献、选择的附件与重复字段决策。
   * @param scanId 扫描令牌。
   * @param selections 文献 id、附件相对路径与字段来源。
   * @returns 导入汇总。
   */
  zoteroImport: (
    scanId: string,
    selections: ZoteroSelection[],
  ) => Promise<ZoteroImportResult>
  /**
   * @description 启用或停用 Zotero Connector 服务。
   * @param enabled 是否启用。
   * @returns 当前开关、监听状态及可能的绑定错误。
   */
  connectorSetEnabled: (enabled: boolean) => Promise<ZoteroConnectorStatus & { error?: string }>
  /**
   * @description 抓取网页入库题录，接受论文网页链接或 DOI。
   * @param input 论文网页链接或 DOI。
   * @returns 题录元数据、可用的 PDF 直链与附件信息。
   */
  fetchWebMetadata: (
    input: string,
  ) => Promise<PaperMeta & { pdfUrl?: string, attachments?: CaptureAttachment[] }>
}
