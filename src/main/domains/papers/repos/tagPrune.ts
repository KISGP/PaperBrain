/**
 * @description 零引用标签清理：全库剪除与单点移除共用同一份「标签被哪些表引用」的定义。
 */

import { type Tx } from '@main/infra/db/client'
import { type SQL, sql } from 'drizzle-orm'

// 标签引用来源表；新增引用来源时只改这里，两处清理的判定随之同步。
const TAG_REFERENCE_TABLES = ['item_tags', 'venue_tags', 'venue_easyscholar_metrics'] as const

const tagReferences = sql.join(
  TAG_REFERENCE_TABLES.map(table => sql`SELECT tag_id FROM ${sql.raw(table)}`),
  sql` UNION `,
)

/**
 * @description 拼出「没有任何来源引用该标签」的条件片段。
 * @param id 标签标识。
 * @returns 以 AND 连接的 NOT EXISTS 条件。
 */
function unreferencedBy(id: string): SQL {
  return sql.join(
    TAG_REFERENCE_TABLES.map(table => sql`AND NOT EXISTS (SELECT 1 FROM ${sql.raw(table)} WHERE tag_id = ${id})`),
    sql` `,
  )
}

/**
 * @description 零引用标签清理（幂等）：删除「无任何直接挂载、且不是任何被引用标签祖先」的字典行。
 * 仅经子级被引用的结构性父节点保留（否则子标签的父链断裂）。
 * @param tx 调用方的写入事务。
 */
export function pruneZeroRefTags(tx: Tx): void {
  tx.run(sql`
    WITH RECURSIVE ref(id) AS (${tagReferences}),
    up(id) AS (
      SELECT id FROM ref
      UNION
      SELECT t.parent_id FROM tags t JOIN up ON t.id = up.id WHERE t.parent_id IS NOT NULL
    )
    DELETE FROM tags WHERE id NOT IN (SELECT id FROM up)
  `)
}

/**
 * @description 移除单个已失去全部引用的标签，用户设置过颜色的标签保留。
 * @param tx 调用方的写入事务。
 * @param id 待移除的标签标识。
 * @returns 被移除标签的父标签标识；标签仍被引用、仍有子级或带显式颜色时返回 undefined。
 * @remarks 父标签是否随之移除由调用方按返回值决定。
 */
export function removeUnusedTag(tx: Tx, id: string): { parentId: string | null } | undefined {
  const removed = tx.get<{ parent_id: string | null }>(sql`
    DELETE FROM tags
    WHERE id = ${id}
      AND color IS NULL
      ${unreferencedBy(id)}
      AND NOT EXISTS (SELECT 1 FROM tags child WHERE child.parent_id = ${id})
    RETURNING parent_id
  `)
  return removed && { parentId: removed.parent_id }
}
