/**
 * @description 主进程 PDF 正文提取（全局聊天 read_paper_text 工具后端）：按文件缓存整册页文本，
 * 提取经 infra/pdfiumText 单点（空格合成 + 码点清洗），wasm 实例与渲染类调用共享。
 * 光栅与模型推理仍走 extract worker。
 */

import { type AttachmentFiles } from '@main/domains/extract/attachmentFiles'
import { type Core } from '@main/infra/core'
import { attachmentPath } from '@main/infra/paths'
import { extractPdfPages } from '@main/infra/pdfiumText'
import { type PaperTextSource } from '@shared/types'
import { readFile, stat } from 'fs-extra'

/**
 * @description 单页文本字符上限：超长页截断并附标记，防止工具输出撑爆会话上下文。
 */
const PAGE_CHAR_CAP = 12_000
/**
 * @description 整册页文本缓存份数上限（LRU 淘汰；连续读同一论文区间命中缓存）。
 */
const CACHE_MAX = 2

/**
 * @description 缓存的整册文本（文件 size+mtime 双校验，外部改动即重提取）。
 */
interface DocText { size: number, mtimeMs: number, totalPages: number, pages: string[] }

const cache = new Map<string, DocText>()

/**
 * @description 提取整册各页文本（提取单点 raw 直调，码点清洗与空格合成在单点完成）。
 */
async function loadDocText(path: string): Promise<DocText> {
  const [bytes, st] = await Promise.all([
    readFile(path),
    stat(path),
  ])
  const { total: totalPages, pages: extracted } = await extractPdfPages(bytes)
  return {
    size: st.size,
    mtimeMs: st.mtimeMs,
    totalPages,
    pages: extracted.map(p => capPage(normalizePageText(p.text))),
  }
}

/**
 * @description 页文本版式清洗：归并行尾空白与多余空行。
 */
function normalizePageText(s: string): string {
  return s.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim()
}

/**
 * @description 超长页截断（保留头部并附截断标记，模型可知非完整页）。
 */
function capPage(text: string): string {
  if (text.length <= PAGE_CHAR_CAP)
    return text
  return `${text.slice(0, PAGE_CHAR_CAP)}…〔本页文本超长已截断〕`
}

/**
 * @description 装配 PaperTextSource：按论文主 PDF 附件定位文件并提取区间页文本。
 * @param core 存储上下文（附件路径经统一守卫构造）。
 * @param files 附件行读取端口。
 */
export function createPaperTextSource(core: Core, files: AttachmentFiles): PaperTextSource {
  return {
    async readPages(paperId, fromPage, toPage) {
      const att = files.defaultPdfAttachment(paperId)
      if (!att)
        throw new Error('该论文没有 PDF 附件')
      const path = attachmentPath(core, paperId, String(att.fileName))
      const st = await stat(path)
      let doc = cache.get(path)
      if (!doc || doc.size !== st.size || doc.mtimeMs !== st.mtimeMs) {
        doc = await loadDocText(path)
        cache.delete(path)
        cache.set(path, doc)
        while (cache.size > CACHE_MAX) {
          const oldest = cache.keys().next().value
          if (oldest === undefined)
            break
          cache.delete(oldest)
        }
      }
      const totalPages = doc.totalPages
      const from = Math.max(1, Math.floor(fromPage))
      const to = Math.min(totalPages, Math.max(from, Math.floor(toPage)))
      const pages: Array<{ page: number, text: string }> = []
      for (let p = from; p <= to; p++) {
        pages.push({ page: p, text: doc.pages[p - 1] ?? '' })
      }
      return { totalPages, pages }
    },
  }
}
