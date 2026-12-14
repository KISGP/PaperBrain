/**
 * @description 主进程 ⇄ 检索 worker（UtilityProcess）请求-响应协议：parentPort postMessage 逐条 JSON。
 * 服务类型（结果/进度）与渲染层共用 @shared/search/local/types；论文完整行由主进程回填，
 * worker 只回论文 id（PaperDetail 组装所需的多表查询留在主进程读写连接上）。
 */

import { type LibrarySearchMatch, type LibrarySearchProgress } from '@shared/search/local/types'

/**
 * @description worker 返回的单篇命中（不含论文完整行）。
 */
export interface WorkerSearchItem {
  /** 论文 id。 */
  paperId: string
  /** 按相关度排列的命中摘录。 */
  matches: LibrarySearchMatch[]
  /** 纠错代价相同的论文按此来源相关度分值排序。 */
  score: number
  /** 是否至少一个检索词必须通过拼写候选命中。 */
  approximate: boolean
}

/**
 * @description 检索请求载荷（reqId 由主进程客户端统一分配）。
 */
export interface SearchRequestPayload { type: 'search', query: string, cursor: string | null, limit: number }

/**
 * @description 刷新请求载荷。
 */
export interface RefreshRequestPayload { type: 'refresh', rebuild: boolean }

/**
 * @description 待索引任务，空附件编号代表元数据。
 */
export interface IndexChange {
  /** 论文编号。 */
  paper_id: string
  /** 附件编号。 */
  attachment_id: string
  /** 本次变更的确认凭据。 */
  revision: string
}

/**
 * @description 主进程 → worker 消息。
 */
export type WorkerRequest
  = | (SearchRequestPayload & { reqId: number })
    | (RefreshRequestPayload & { reqId: number })
    | { type: 'dirty' }

/**
 * @description worker → 主进程消息。
 */
export type WorkerResponse
  = | {
    type: 'search:ok'
    reqId: number
    items: WorkerSearchItem[]
    has_more: boolean
    next: string | null
    progress: LibrarySearchProgress
  }
  | { type: 'search:err', reqId: number, message: string }
  | { type: 'refresh:ok', reqId: number, progress: LibrarySearchProgress }
  | { type: 'progress', progress: LibrarySearchProgress }
  | { type: 'indexed', changes: IndexChange[] }
  | { type: 'scan:failed', message: string }
