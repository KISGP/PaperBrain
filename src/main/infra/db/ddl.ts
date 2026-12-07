/**
 * @description 运行时 DDL 生成：从 drizzle 表定义（drizzle.ts，唯一事实源）拼 CREATE TABLE / CREATE INDEX。
 * 只支持本项目用到的列属性面：literal DEFAULT（string/number）、notNull、单列主键、
 * 复合主键、单列外键 REFERENCES、显式命名索引/唯一索引；SQL 形态的 DEFAULT 不在支持面内，
 * 函数式 default（$defaultFn/$onUpdate）仅运行时注入、不落 DDL。
 */

import type { SQLiteColumn, SQLiteTable } from 'drizzle-orm/sqlite-core'
import {
  getTableConfig,

} from 'drizzle-orm/sqlite-core'

const QUOTE = /'/g

/**
 * @description 字面量 DEFAULT → SQL 文本（string 单引号转义、number 原样；其余类型不支持）。
 */
function renderDefault(value: unknown): string {
  if (typeof value === 'string')
    return `'${value.replace(QUOTE, '\'\'')}'`
  if (typeof value === 'number' || typeof value === 'bigint')
    return String(value)
  if (typeof value === 'boolean')
    return value ? '1' : '0'
  throw new Error(`ddl.ts 不支持的 DEFAULT 字面量类型: ${String(value)}`)
}

/**
 * @description 单列定义片段：列名 类型 [NOT NULL] [PRIMARY KEY] [REFERENCES t(c)] [DEFAULT lit]。
 */
function renderColumn(c: SQLiteColumn): string {
  const parts = [
    c.name,
    c.getSQLType(),
  ]
  if (c.primary)
    parts.push('PRIMARY KEY')
  if (c.notNull && !c.primary)
    parts.push('NOT NULL')
  // $onUpdate/$defaultFn 会把 hasDefault 置真而 default 为 undefined；DEFAULT 子句只认字面量
  if (c.default !== undefined)
    parts.push(`DEFAULT ${renderDefault(c.default)}`)
  return parts.join(' ')
}

/**
 * @description 单表的外键片段：全部按表级 FOREIGN KEY 输出（与列内联 REFERENCES 语义等价，含 ON DELETE 动作）。
 */
function renderForeignKeys(table: SQLiteTable): string[] {
  const cfg = getTableConfig(table)
  return cfg.foreignKeys.map((key) => {
    const r = key.reference()
    const localNames = r.columns.map(c => c.name)
    const foreignTable = getTableConfig(r.foreignTable)
    const foreignNames = r.foreignColumns.map(c => c.name)
    const onDelete = key.onDelete
      ? ` ON DELETE ${key.onDelete.toUpperCase()}`
      : ''
    return `FOREIGN KEY(${localNames.join(', ')}) REFERENCES ${foreignTable.name}(${foreignNames.join(', ')})${onDelete}`
  })
}

/**
 * @description 单表 CREATE TABLE：列定义 + 表级复合主键 + 表级外键。
 */
function renderCreateTable(table: SQLiteTable): string {
  const cfg = getTableConfig(table)
  const lines = cfg.columns.map(c => renderColumn(c as Parameters<typeof renderColumn>[0]))
  for (const pk of cfg.primaryKeys) {
    lines.push(`PRIMARY KEY(${pk.columns.map(c => c.name).join(', ')})`)
  }
  lines.push(...renderForeignKeys(table))
  return `CREATE TABLE IF NOT EXISTS ${cfg.name}(\n  ${lines.join(',\n  ')}\n)`
}

/**
 * @description 全部 CREATE INDEX：显式命名索引与唯一索引。
 */
function renderCreateIndexes(table: SQLiteTable): string[] {
  const cfg = getTableConfig(table)
  const out: string[] = []
  for (const ix of cfg.indexes) {
    const cols = ix.config.columns.map(c => (c as SQLiteColumn).name)
    const unique = ix.config.unique ? 'UNIQUE ' : ''
    out.push(
      `CREATE ${unique}INDEX IF NOT EXISTS ${ix.config.name} ON ${cfg.name}(${cols.join(', ')})`,
    )
  }
  return out
}

/**
 * @description 生成建库脚本（表在前、索引在后，语句间以分号分隔），schema.ts 直接 exec。
 * @param tables 本库的表集合（serverTables / localTables）。
 * @param extraIndexSql 表达式索引透传语句（仅 server 集合携带）。
 */
export function generateSchemaSql(
  tables: SQLiteTable[],
  extraIndexSql: string[] = [],
): string {
  const stmts: string[] = []
  for (const table of tables) {
    stmts.push(renderCreateTable(table))
    stmts.push(...renderCreateIndexes(table))
  }
  stmts.push(...extraIndexSql)
  return `${stmts.join(';\n')};`
}
