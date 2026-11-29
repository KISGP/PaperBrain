import type { PdfOutlineNode } from '@shared/types'
import type { DbHandle } from '../../../infra/db/client'
// 附件生成大纲仓储：每个 PDF 附件一份扁平节点 JSON。
import { eq } from 'drizzle-orm'
import log from 'electron-log/main'
import { attachmentOutlines } from '../../../infra/db/drizzle'

const outlineLog = log.scope('attachment-outline')

/**
 * @description 校验数据库中的平铺大纲 JSON。
 * @param value 解析后的数据库值。
 * @returns 结构有效时返回节点数组，否则返回 null。
 */
function parseNodes(value: unknown): PdfOutlineNode[] | null {
  if (!Array.isArray(value) || value.length > 20_000)
    return null
  const nodes: PdfOutlineNode[] = []
  for (const item of value) {
    if (typeof item !== 'object' || item === null)
      return null
    const node = item as Record<string, unknown>
    if (
      typeof node.title !== 'string'
      || !node.title.trim()
      || node.title.length > 2_000
      || !Number.isInteger(node.page)
      || (node.page as number) < 1
      || typeof node.ratioY !== 'number'
      || !Number.isFinite(node.ratioY)
      || node.ratioY < 0
      || node.ratioY > 1
      || !Array.isArray(node.children)
      || node.children.length !== 0
    ) {
      return null
    }
    nodes.push({
      title: node.title,
      page: node.page as number,
      ratioY: node.ratioY,
      children: [],
    })
  }
  return nodes
}

/**
 * @description 读取附件的生成大纲；缺少或损坏时返回 null。
 * @param handle SQLite 句柄。
 * @param attachmentId PDF 附件 id。
 */
export function get(handle: DbHandle, attachmentId: string): PdfOutlineNode[] | null {
  const row = handle.db
    .select({ nodes: attachmentOutlines.nodes })
    .from(attachmentOutlines)
    .where(eq(attachmentOutlines.attachmentId, attachmentId))
    .get()
  if (!row)
    return null
  try {
    const parsed = parseNodes(JSON.parse(row.nodes) as unknown)
    if (!parsed?.length) {
      outlineLog.warn(`附件大纲数据无效，按未生成处理: attachment=${attachmentId}`)
      return null
    }
    return parsed
  }
  catch (e) {
    outlineLog.warn(
      `附件大纲 JSON 无法解析，按未生成处理: attachment=${attachmentId}: ${String((e as Error)?.message ?? e)}`,
    )
    return null
  }
}

/**
 * @description 保存或替换附件的平铺大纲。
 * @param handle SQLite 句柄。
 * @param attachmentId PDF 附件 id。
 * @param nodes 全部生成的大纲节点。
 */
export function put(handle: DbHandle, attachmentId: string, nodes: PdfOutlineNode[]): void {
  handle.db
    .insert(attachmentOutlines)
    .values({
      attachmentId,
      nodes: JSON.stringify(nodes),
    })
    .onConflictDoUpdate({
      target: attachmentOutlines.attachmentId,
      set: {
        nodes: JSON.stringify(nodes),
      },
    })
    .run()
}
