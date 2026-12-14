/**
 * @description Zotero 扫描条目类型：主进程、扫描核心与扫描 worker 共用。
 */

import { type ZoteroScanMeta } from '@shared/zotero'

/**
 * @description 扫描到的 Zotero 附件文件(源路径与导入目标相对路径)。
 */
export interface ZoteroFile { path: string, source: string, size: number }

/**
 * @description 扫描到的 Zotero 条目(字段已清理、限制长度)。
 */
export interface ZoteroItem {
  id: string
  key: string
  itemType: string
  metadata: ZoteroScanMeta
  tags: string[]
  files: ZoteroFile[]
}

/**
 * @description 扫描进程分批压缩条目，主进程仅按需展开当前批。
 */
export interface ZoteroBatch {
  ids: string[]
  data: Uint8Array
  attachments: number
}
