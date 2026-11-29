// Zotero 扫描条目类型：主进程、扫描核心与扫描 worker 共用。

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
  metadata: Record<string, unknown> & {
    title: string
    authors: string[]
    year: number | null
    venue: string
    doi: string
  }
  tags: string[]
  files: ZoteroFile[]
}
