import { type AttachmentFiles } from '@main/domains/extract/attachmentFiles'
import { requireModels } from '@main/domains/extract/modelAssets'
import { get, put } from '@main/domains/extract/repos/attachmentOutlines'
import { insertTask } from '@main/domains/extract/repos/extractTasks'
import { type ExtractorService } from '@main/domains/extract/service'
import { type Core } from '@main/infra/core'
import { attachmentPath } from '@main/infra/paths'
import { LAYOUT_CLS } from '@shared/lib/layoutModel'
import { type PdfOutlineNode, type TranslateDetectResult } from '@shared/types'
import { existsSync } from 'fs-extra'

/**
 * @description 大纲检测所需依赖。
 */
export interface OutlineDeps {
  core: Core
  extractor: ExtractorService
  waiters: Map<string, (result: TranslateDetectResult) => void>
  files: AttachmentFiles
  /** 大纲落库后置脏本地全文索引（大纲标题进索引）。 */
  markLibraryDirty: (paperIds?: string[]) => void
}

/**
 * @description 校验附件归属并取得其 id 与 PDF 路径。
 * @param core 存储上下文。
 * @param files 附件行读取端口。
 * @param paperId 论文 id。
 * @param fileName 附件文件名。
 * @returns 附件 id 与磁盘路径。
 */
function resolvePdf(
  core: Core,
  files: AttachmentFiles,
  paperId: string,
  fileName: string,
): { attachmentId: string, path: string } {
  if (!paperId || !fileName || !/\.pdf$/i.test(fileName)) {
    throw new Error('PDF 附件参数无效')
  }
  const attachment = files.getAttachmentByItem(paperId, fileName)
  if (!attachment || attachment.ext !== 'pdf')
    throw new Error('PDF 附件不存在')
  return {
    attachmentId: attachment.id,
    path: attachmentPath(core, paperId, fileName),
  }
}

/**
 * @description 读取附件已保存的大纲。
 * @param core 存储上下文。
 * @param files 附件行读取端口。
 * @param paperId 论文 id。
 * @param fileName PDF 附件文件名。
 * @returns 已保存的大纲；尚未提取时返回 null。
 */
export function getForAttachment(
  core: Core,
  files: AttachmentFiles,
  paperId: string,
  fileName: string,
): PdfOutlineNode[] | null {
  const { attachmentId } = resolvePdf(core, files, paperId, fileName)
  return get(core.handle, attachmentId)
}

/**
 * @description 扫描 PDF 全文并保存识别到的平铺标题大纲。
 * @param deps 检测任务依赖与回值桥。
 * @param paperId 论文 id。
 * @param fileName PDF 附件文件名。
 * @returns 按阅读顺序排列的标题节点。
 * @remarks 检测结果按附件缓存；没有可用标题时不保存空大纲，调用方可稍后重试。
 */
export async function extractForAttachment(
  deps: OutlineDeps,
  paperId: string,
  fileName: string,
): Promise<PdfOutlineNode[]> {
  const { core, extractor, waiters } = deps
  const { attachmentId, path } = resolvePdf(core, deps.files, paperId, fileName)
  const saved = get(core.handle, attachmentId)
  if (saved)
    return saved
  if (!existsSync(path))
    throw new Error(`PDF 文件不存在：${fileName}`)
  requireModels(core, 'layout')
  const rowId = insertTask(core.localHandle, {
    kind: 'outline',
    paperId,
    attachmentId,
    pdfPath: path,
    priority: 50,
  })
  if (!rowId)
    throw new Error('该 PDF 的大纲正在提取')
  const wait = new Promise<TranslateDetectResult>(resolve => waiters.set(rowId, resolve))
  extractor.notify()
  const result = await wait
  if (!result.pages || result.error)
    throw new Error(result.error || 'PDF 大纲检测失败')

  const nodes: PdfOutlineNode[] = []
  const seen = new Set<string>()
  for (let i = 0; i < result.pages.length; i++) {
    const page = result.pages[i]
    const blocks = page.blocks
      .filter(block => block.cls === LAYOUT_CLS.paragraphTitle && block.score >= 0.25)
      .sort((a, b) => a.y1 - b.y1 || a.x1 - b.x1)
    for (const block of blocks) {
      const title = block.text.replace(/\s+/g, ' ').trim()
      const key = `${i + 1}\u001F${title}`
      if (!title || seen.has(key))
        continue
      seen.add(key)
      nodes.push({
        title,
        page: i + 1,
        ratioY: page.pageH > 0
          ? Math.max(0, Math.min(1, block.y1 / page.pageH))
          : 0,
        children: [],
      })
    }
  }
  if (!nodes.length)
    throw new Error('未识别到可用标题')
  put(core.handle, attachmentId, nodes)
  deps.markLibraryDirty([paperId])
  return nodes
}
