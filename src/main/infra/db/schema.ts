/**
 * @description 建库：DDL 由 ddl.ts 从 drizzle.ts 表定义生成；schema 变更按删库重建收敛，无运行时迁移/补列逻辑。
 */

import { type DbHandle } from '@main/infra/db/client'
import { generateSchemaSql } from '@main/infra/db/ddl'
import { type SQLiteTable } from 'drizzle-orm/sqlite-core'

/**
 * @description 建库：按传入表集合生成并执行 DDL。
 * @param handle 目标库句柄。
 * @param tables 本库表集合（serverTables / localTables）。
 * @param extraSchemaSql 表定义之外的透传语句：表达式索引与读视图（仅 server 集合携带）。
 */
export function createSchema(
  handle: DbHandle,
  tables: SQLiteTable[],
  extraSchemaSql: string[] = [],
): void {
  handle.raw.exec(generateSchemaSql(tables, extraSchemaSql))
}
