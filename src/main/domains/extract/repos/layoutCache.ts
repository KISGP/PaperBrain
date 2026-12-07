/**
 * @description 版面检测页面缓存（layout_page_cache）：附件 × 模型 × 页 → 全量检测行 JSON。
 * 检测 worker 产出后由检测池写入，业务任务读缓存跳过重复推理。
 */

import type { DbHandle } from '@main/infra/db/client'
import type { LayoutBox } from '@shared/lib/layoutModel'
import { newId, nowTs } from '@main/infra/db/client'
import { layoutPageCache } from '@main/infra/db/drizzle'
import { and, eq, inArray } from 'drizzle-orm'
import log from 'electron-log/main'

const cacheLog = log.scope('layout-cache')

/**
 * @description 读某附件某模型某页的缓存检测框；未命中返回 null。
 * @param handle SQLite 句柄。
 * @param attachmentId PDF 附件 id。
 * @param model 版面检测模型标识。
 * @param page PDF 页码。
 * @returns 完整有效的检测框数组；缺失或损坏时返回 null。
 * @remarks 缓存数组中存在无效行时整页按未命中处理，避免候选顺序发生偏移。
 */
export function get(
  handle: DbHandle,
  attachmentId: string,
  model: string,
  page: number,
): LayoutBox[] | null {
  const row = handle.db
    .select({ boxes: layoutPageCache.boxes })
    .from(layoutPageCache)
    .where(
      and(
        eq(layoutPageCache.attachmentId, attachmentId),
        eq(layoutPageCache.model, model),
        eq(layoutPageCache.page, page),
      ),
    )
    .get()
  if (!row)
    return null
  try {
    const parsed = JSON.parse(row.boxes) as unknown
    if (
      !Array.isArray(parsed)
      || !parsed.every(
        (b): b is LayoutBox =>
          typeof b === 'object'
          && b !== null
          && typeof (b as LayoutBox).cls === 'number'
          && typeof (b as LayoutBox).score === 'number'
          && typeof (b as LayoutBox).x1 === 'number'
          && typeof (b as LayoutBox).y1 === 'number'
          && typeof (b as LayoutBox).x2 === 'number'
          && typeof (b as LayoutBox).y2 === 'number',
      )
    ) {
      cacheLog.warn(`版面缓存结构无效，按未命中处理: attachment=${attachmentId} page=${page}`)
      return null
    }
    return parsed
  }
  catch (error) {
    cacheLog.warn(
      `版面缓存 JSON 无法解析，按未命中处理: attachment=${attachmentId} page=${page}: ${String((error as Error)?.message ?? error)}`,
    )
    return null
  }
}

/**
 * @description 写入/覆盖某附件某模型某页的缓存检测框（同键 upsert）。
 */
export function put(
  handle: DbHandle,
  attachmentId: string,
  model: string,
  page: number,
  boxes: LayoutBox[],
): void {
  handle.db
    .insert(layoutPageCache)
    .values({
      id: newId(),
      attachmentId,
      model,
      page,
      boxes: JSON.stringify(boxes),
      createdAt: nowTs(),
    })
    .onConflictDoUpdate({
      target: [layoutPageCache.attachmentId, layoutPageCache.model, layoutPageCache.page],
      set: {
        boxes: JSON.stringify(boxes),
        createdAt: nowTs(),
      },
    })
    .run()
}

/**
 * @description 删除附件联动：清其全部版面缓存行（删除附件/论文的命令编排层调用；跨库无 FK 级联）。
 */
export function deleteByAttachments(handle: DbHandle, attachmentIds: string[]): void {
  if (!attachmentIds.length)
    return
  handle.db
    .delete(layoutPageCache)
    .where(inArray(layoutPageCache.attachmentId, attachmentIds))
    .run()
}
