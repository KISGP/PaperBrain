import type Database from 'better-sqlite3'
// 本地检索持久化 schema（local.sqlite）：表名单点导出供 typosuggest / indexing / query 共用，
// DDL 与版本重建在此单点。FTS5 虚表不适配 drizzle DDL 生成器，故手写 DDL。

/**
 * @description FTS 虚表：索引行（trigram 分词）。
 */
export const FTS_TABLE = 'library_search_fts'

/**
 * @description 附件版本状态表：断点续传与复用判定。
 */
export const FILES_TABLE = 'library_search_files'

/**
 * @description 拼写候选词频词表。
 */
export const VOCAB_TABLE = 'library_search_vocab'

/**
 * @description 索引元信息表（index_format 版本标记）。
 */
export const META_TABLE = 'library_search_meta'

/**
 * @description 索引数据格式版本：提取或入库语义变更时递增，不匹配即自动全量重建。
 */
export const INDEX_FORMAT_VERSION = '2'

/**
 * @description 批注行的入库分段分隔符（评注␟摘录…），查询端按它拆出去重与展示文本。
 */
export const ANNOTATION_SEP = '\u001F'

/**
 * @description 建立（或按版本重建）本地检索四表。
 * @remarks 版本不匹配时清空索引与断点表，由启动后的全量扫描按新语义重建（不删库）。
 * @param localDb 设备库读写连接。
 */
export function createSchema(localDb: Database.Database): void {
  localDb.exec(
    `CREATE VIRTUAL TABLE IF NOT EXISTS ${FTS_TABLE} USING fts5(
      paper_id UNINDEXED,
      source_kind UNINDEXED,
      source_id UNINDEXED,
      file_name UNINDEXED,
      page UNINDEXED,
      body,
      tokenize='trigram'
    );
    CREATE TABLE IF NOT EXISTS ${FILES_TABLE} (
      attachment_id TEXT PRIMARY KEY,
      paper_id TEXT NOT NULL,
      file_name TEXT NOT NULL,
      file_size INTEGER NOT NULL,
      file_mtime REAL NOT NULL,
      state TEXT NOT NULL,
      error TEXT,
      indexed_pages INTEGER,
      total_pages INTEGER
    );
    CREATE TABLE IF NOT EXISTS ${VOCAB_TABLE} (
      word TEXT PRIMARY KEY,
      freq INTEGER NOT NULL
    ) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS ${META_TABLE} (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    ) WITHOUT ROWID;`,
  )
  const meta = localDb
    .prepare(`SELECT value FROM ${META_TABLE} WHERE key = 'index_format'`)
    .get() as { value: string } | undefined
  if (meta?.value !== INDEX_FORMAT_VERSION) {
    localDb.exec(`DELETE FROM ${FTS_TABLE}; DELETE FROM ${FILES_TABLE};`)
    localDb
      .prepare(`INSERT OR REPLACE INTO ${META_TABLE} (key, value) VALUES ('index_format', ?)`)
      .run(INDEX_FORMAT_VERSION)
  }
}
