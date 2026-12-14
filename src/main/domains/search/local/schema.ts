import type Database from 'better-sqlite3'

export const FTS_TABLE = 'library_search_fts'
export const ROWS_TABLE = 'library_search_rows'
export const FILES_TABLE = 'library_search_files'
export const VOCAB_TABLE = 'library_search_vocab'
export const META_TABLE = 'library_search_meta'
export const INDEX_FORMAT_VERSION = '3'
export const SHORT_TABLE = 'library_search_short'
export const SPELL_TABLE = 'library_search_spell'

/**
 * @description 以码点编码精确子串，沿用 SQLite lower 对 ASCII 的折叠规则，标点也可检索。
 */
export function gramToken(value: string): string {
  return Array.from(value, codeToken).join('x')
}

/**
 * @description 将单个字符编码成不含分隔符的十六进制词项。
 */
function codeToken(char: string): string {
  const code = char.codePointAt(0)!
  return (code >= 65 && code <= 90
    ? code + 32
    : code).toString(16)
}

/**
 * @description 同一行的重复子串只写入一次，拼写索引只需二元组。
 */
function grams(body: string, singles: boolean): string {
  const tokens = new Set<string>()
  let previous = ''
  for (const char of body) {
    const token = codeToken(char)
    if (singles)
      tokens.add(token)
    if (previous)
      tokens.add(`${previous}x${token}`)
    previous = token
  }
  return [...tokens].join(' ')
}

/** 批注分段分隔符，摘录时还原为空格。 */
export const ANNOTATION_SEP = '\u001F'

/**
 * @description 正文表按归属定位旧行。FTS 使用外部内容模式，触发器在同一事务内维护倒排索引和逐行去重的词频。
 * @param db 设备库写连接。
 * @param rebuild 用户主动要求重新提取全部内容。
 * @returns 是否尚未完成初次建库。
 */
export function createSchema(db: Database.Database, rebuild = false): boolean {
  db.function('library_grams', { deterministic: true }, (body: string, singles: number) => grams(body, Boolean(singles)))
  db.function('library_words', { deterministic: true }, (body: string) =>
    JSON.stringify(Array.from(new Set(body.toLowerCase().match(/\b[a-z]{4,32}\b/g)))))
  return db.transaction(() => {
    db.exec(`CREATE TABLE IF NOT EXISTS ${META_TABLE} (key TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID`)
    const version = db.prepare(`SELECT value FROM ${META_TABLE} WHERE key = 'index_format'`).pluck().get()
    const complete = db.prepare(
      'SELECT count(*) FROM sqlite_schema WHERE type = ? AND name IN (?, ?, ?, ?, ?, ?)',
    ).pluck().get('table', ROWS_TABLE, FTS_TABLE, FILES_TABLE, VOCAB_TABLE, SHORT_TABLE, SPELL_TABLE) === 6
    if (rebuild || version !== INDEX_FORMAT_VERSION || !complete) {
      db.exec(`
        DROP TABLE IF EXISTS ${SHORT_TABLE};
        DROP TABLE IF EXISTS ${SPELL_TABLE};
        DROP TABLE IF EXISTS ${FTS_TABLE};
        DROP TABLE IF EXISTS ${ROWS_TABLE};
        DROP TABLE IF EXISTS ${FILES_TABLE};
        DROP TABLE IF EXISTS ${VOCAB_TABLE};
        DELETE FROM ${META_TABLE};
      `)
      db.prepare(`INSERT INTO ${META_TABLE} VALUES ('index_format', ?)`).run(INDEX_FORMAT_VERSION)
    }
    db.exec(`
      CREATE TABLE IF NOT EXISTS ${ROWS_TABLE} (
        id INTEGER PRIMARY KEY, paper_id TEXT NOT NULL, source_kind TEXT NOT NULL,
        source_id TEXT, file_name TEXT, page INTEGER, body TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS library_rows_paper ON ${ROWS_TABLE}(paper_id, source_kind);
      CREATE INDEX IF NOT EXISTS library_rows_source ON ${ROWS_TABLE}(source_id, source_kind);
      CREATE VIRTUAL TABLE IF NOT EXISTS ${FTS_TABLE} USING fts5(
        paper_id UNINDEXED, source_kind UNINDEXED, source_id UNINDEXED, file_name UNINDEXED,
        page UNINDEXED, body, content='${ROWS_TABLE}', content_rowid='id', tokenize='trigram'
      );
      CREATE TABLE IF NOT EXISTS ${FILES_TABLE} (
        attachment_id TEXT PRIMARY KEY, paper_id TEXT NOT NULL, file_name TEXT NOT NULL,
        file_size INTEGER NOT NULL, file_mtime REAL NOT NULL, state TEXT NOT NULL,
        error TEXT, indexed_pages INTEGER, total_pages INTEGER
      );
      CREATE INDEX IF NOT EXISTS library_files_paper ON ${FILES_TABLE}(paper_id);
      CREATE TABLE IF NOT EXISTS ${VOCAB_TABLE} (
        id INTEGER PRIMARY KEY, word TEXT UNIQUE NOT NULL, freq INTEGER NOT NULL
      );
      CREATE VIRTUAL TABLE IF NOT EXISTS ${SHORT_TABLE} USING fts5(
        grams, content='', contentless_delete=1, detail=none
      );
      CREATE VIRTUAL TABLE IF NOT EXISTS ${SPELL_TABLE} USING fts5(
        grams, content='', contentless_delete=1, detail=none
      );
      CREATE TEMP TRIGGER IF NOT EXISTS library_spell_insert AFTER INSERT ON ${VOCAB_TABLE} BEGIN
        INSERT INTO ${SPELL_TABLE}(rowid, grams) VALUES (NEW.rowid, library_grams(NEW.word, 0));
      END;
      CREATE TEMP TRIGGER IF NOT EXISTS library_spell_delete AFTER DELETE ON ${VOCAB_TABLE} BEGIN
        DELETE FROM ${SPELL_TABLE} WHERE rowid = OLD.rowid;
      END;
      CREATE INDEX IF NOT EXISTS library_vocab_empty ON ${VOCAB_TABLE}(freq) WHERE freq = 0;
      CREATE TEMP TRIGGER IF NOT EXISTS library_insert AFTER INSERT ON ${ROWS_TABLE} BEGIN
        INSERT INTO ${SHORT_TABLE}(rowid, grams) VALUES (NEW.id, library_grams(NEW.body, 1));
        INSERT INTO ${FTS_TABLE}(rowid, body) VALUES (NEW.id, NEW.body);
        INSERT INTO ${VOCAB_TABLE}(word, freq)
          SELECT value, 1 FROM json_each(library_words(NEW.body)) WHERE true
          ON CONFLICT(word) DO UPDATE SET freq = freq + 1;
      END;
      CREATE TEMP TRIGGER IF NOT EXISTS library_delete AFTER DELETE ON ${ROWS_TABLE} BEGIN
        DELETE FROM ${SHORT_TABLE} WHERE rowid = OLD.id;
        INSERT INTO ${FTS_TABLE}(${FTS_TABLE}, rowid, body) VALUES ('delete', OLD.id, OLD.body);
        UPDATE ${VOCAB_TABLE} SET freq = freq - 1 WHERE word IN (SELECT value FROM json_each(library_words(OLD.body)));
        DELETE FROM ${VOCAB_TABLE} WHERE freq = 0;
      END;
    `)
    return !db.prepare(`SELECT 1 FROM ${META_TABLE} WHERE key = 'ready'`).get()
  })()
}
