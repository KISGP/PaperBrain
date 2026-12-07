/**
 * @description 全文句子锚点聚合：collectAnchoredPages 把 pdf worker 现算的「带句子 id 的逐页文本」
 * 转成 session.pages 供会话注入；批注定位实际走 worker locateKeyword，不经此处。
 */

import type { PdfDocClient } from '@renderer/features/pdf/pdfWorker/pdfClient'

/**
 * @description 取该文档「带句子 id 的逐页文本」，返回值直接作为 session.pages 交给主进程。
 * @remarks 切句与 quads 由 pdf worker 现算，与批注定位同源；每次调用都现算，渲染侧不留缓存。
 */
export async function collectAnchoredPages(client: PdfDocClient): Promise<string[]> {
  const { pages } = await client.anchorPages()
  return pages
}
