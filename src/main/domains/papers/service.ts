/**
 * @description 论文条目 CRUD 与外部元数据入库。
 * 不变量：DB 事务是唯一提交点，磁盘动作围绕提交点先暂存、后生效——任何失败只落在
 * 孤儿文件方向（文件多于行），残留由附件启动修复收敛；禁止产生「行在文件无」的死行。
 */

import { setImmediate } from 'node:timers/promises'
import { allAttachments, defaultPdfAttachment, getAttachmentByItem, isImageReferenceDocument, iteratePastedImageReferences, resolvePastedImage } from '@main/domains/attachments'
import { findDuplicate } from '@main/domains/papers/duplicate'
import { autoProgressOf } from '@main/domains/papers/progress'
import { listAnnotations } from '@main/domains/papers/repos/annotations'
import { allPapers, getPaper, getPaperBibtex, insertPaper, deletePaper as papersRepoDeletePaper, setPaperBibtex, updatePaperRow } from '@main/domains/papers/repos/papers'
import { type Core } from '@main/infra/core'
import { type DbHandle, type Json, newId } from '@main/infra/db/client'
import { resolveFolder } from '@main/infra/paths'
import { absUrl, arxivIdFromUrl, normalizeArxivId, normalizeDoi } from '@shared/arxiv/domain'
import { isPastedImageAttachmentPath } from '@shared/lib/markdownImages'
import { type UnreferencedPastedImageCandidate } from '@shared/types'
import log from 'electron-log/main'
import { existsSync, rmSync } from 'fs-extra'

/**
 * @description BibTeX 获取能力（zotero 转换器实现注入，避免 papers 反向依赖 zotero 类型）。
 */
interface BibtexTranslator {
  bibtexForArticle: (
    ref: { doi?: string | null, arxivId?: string | null },
    signal?: AbortSignal,
  ) => Promise<string>
}

const paperLog = log.scope('papers')

/**
 * @description 查找未被已保存 Markdown 笔记或白板引用的粘贴图片附件。
 * @param core 存储上下文。
 * @param isDocOpen 文档占用判定：有文档正在编辑时其磁盘内容可能落后于未保存修改，该论文整体跳过。
 * @returns 按论文归属的未引用图片候选清单。
 * @remarks 任一笔记或白板读取失败时中止扫描，避免把无法检查的图片列为可删除项；每篇论文之间让出事件循环。
 */
export async function findUnreferencedPastedImages(
  core: Core,
  isDocOpen: (paperId: string, fileName: string) => boolean,
): Promise<UnreferencedPastedImageCandidate[]> {
  const attachmentsByPaper = new Map<string, Array<{ file_name: string }>>()
  for (const attachment of allAttachments(core.handle)) {
    const rows = attachmentsByPaper.get(attachment.item_id)
    if (rows)
      rows.push(attachment)
    else
      attachmentsByPaper.set(attachment.item_id, [attachment])
  }

  const candidates: UnreferencedPastedImageCandidate[] = []
  const papers = allPapers(core.handle) as Array<{ id: string, title?: string | null }>
  for (const paper of papers) {
    const paperAttachments = attachmentsByPaper.get(paper.id) ?? []
    const documents = paperAttachments.map(row => row.file_name).filter(isImageReferenceDocument)
    if (documents.some(name => isDocOpen(paper.id, name))) {
      await setImmediate()
      continue
    }

    const imageNames = paperAttachments
      .map(attachment => attachment.file_name)
      .filter(isPastedImageAttachmentPath)
      .filter((fileName) => {
        try {
          resolvePastedImage(core, paper.id, fileName)
          return true
        }
        catch (error) {
          paperLog.warn(`跳过无法安全读取的粘贴图片: paper=${paper.id} file=${fileName}: ${String((error as Error)?.message ?? error)}`)
          return false
        }
      })
    if (!imageNames.length) {
      await setImmediate()
      continue
    }

    const referenced = new Set(iteratePastedImageReferences(core, paper.id, documents))

    for (const fileName of imageNames) {
      if (!referenced.has(fileName)) {
        candidates.push({
          paperId: paper.id,
          paperTitle: paper.title ?? '',
          fileName,
        })
      }
    }
    await setImmediate()
  }
  return candidates
}

/* ---------- 标注读取 ---------- */

/**
 * @description 论文 PDF 附件的标注行：按文件名定位附件；fileName 为空且允许兜底时取该论文主 PDF 附件。
 * @param handle 主库句柄。
 * @param paperId 论文 id。
 * @param fileName 附件文件名（附件根目录内相对路径；空串表示未指定）。
 * @param opts.fallbackDefaultPdf fileName 为空时是否按主 PDF 附件兜底（agent 清单读取用）。
 * @returns attached 表附件是否定位到（未登记文件视为无标注）；rows 为未经谓词过滤的标注行。
 */
export function paperFileAnnotations(
  handle: DbHandle,
  paperId: string,
  fileName: string,
  opts: { fallbackDefaultPdf?: boolean } = {},
): { attached: boolean, rows: Json[] } {
  const att = fileName
    ? getAttachmentByItem(handle, paperId, fileName)
    : opts.fallbackDefaultPdf
      ? defaultPdfAttachment(handle, paperId)
      : null
  if (!att)
    return { attached: false, rows: [] }
  return {
    attached: true,
    rows: listAnnotations(handle, String(att.id)),
  }
}

/* ---------- 论文 CRUD ---------- */

/**
 * @description 更新论文字段（patch 合并）并返回最新行。
 * @remarks 手动优先：外部写 progress（检查器滑杆）即标记手动挡，数值取 max(手动值, 当前自动估算)——自动估算高于手动值时立即抬升；显式带 progressSource 的调用（恢复自动）不改写。
 */
export function updatePaper(core: Core, id: string, patch: Json): Json {
  if ('progress' in patch && !('progressSource' in patch)) {
    patch = { ...patch, progressSource: 'manual' }
    const manual = Number(patch.progress)
    if (Number.isFinite(manual)) {
      patch = {
        ...patch,
        progress: Math.max(manual, autoProgressOf(core, id)),
      }
    }
  }
  const updated = updatePaperRow(core.handle, id, patch)
  if (!updated)
    throw new Error(`paper not found: ${id}`)
  return updated
}

/**
 * @description 删除论文条目并移除其附件夹目录（标注与依赖行随 FK 级联；本机表行由删论文命令编排层清理）。
 * @remarks 目录删除失败（文件被外部程序占用等）不抛出：行已按删除意图落库，残留目录属
 *  孤儿文件方向（良性），记日志交启动修复记录；调用方（渲染层删除入口）应先关闭该论文的阅读标签。
 */
export function deletePaper(core: Core, id: string): boolean {
  const folder = resolveFolder(core, id)
  const ok = papersRepoDeletePaper(core.handle, id)
  if (ok && existsSync(folder)) {
    try {
      rmSync(folder, { recursive: true, force: true })
    }
    catch (e) {
      paperLog.warn(`论文附件夹删除失败（残留孤儿目录，可手动删除）: ${folder}: ${String((e as Error)?.message ?? e)}`)
    }
  }
  return ok
}

/* ---------- 搜索结果入库 ---------- */

/**
 * @description 外部元数据字符串字段收敛：非字符串归 null，按码点截断到上限。
 * @param v 原始值（可能来自网页抓取等不可信来源）。
 * @param max 字符数上限。
 * @returns 去首尾空白后的字符串；空或非字符串返回 null。
 */
function clampMetaStr(v: unknown, max: number): string | null {
  if (typeof v !== 'string')
    return null
  const s = v.trim()
  return s
    ? [...s].slice(0, max).join('')
    : null
}

/**
 * @description 检索结果或网页条目入库：按 DOI 和标题判重（命中返回 error+paperId），否则新建行（progress=0）。
 * @param core 数据库与存储上下文。
 * @param payload 检索结果或网页元数据；arXiv 来源编号仅用于补全缺失的论文 URL。
 * @param allowDuplicate 是否跳过重复检查。
 * @returns 新论文或已存在论文的标识。
 * @remarks 三条外部数据链（网页抓取/RSS/搜索入库）的汇聚入口，字段按不可信输入收敛：
 *  字符串截断上限（title 500/abstract 10k/venue 300/url 2048/comment 2k/卷期页 100），
 *  authors 收敛为字符串数组（≤50 条、每条 ≤300 字符）。
 */
export function addPaper(core: Core, payload: Json, allowDuplicate = false): Json {
  const title = clampMetaStr(payload.title, 500) ?? ''
  const arxivId = typeof payload.arxiv_id === 'string'
    ? normalizeArxivId(payload.arxiv_id)
    : ''
  const doiNorm = normalizeDoi(typeof payload.doi === 'string'
    ? payload.doi
    : '') || null
  const url = clampMetaStr(payload.url, 2048) ?? (arxivId
    ? absUrl(arxivId)
    : null)

  const existing = allowDuplicate
    ? null
    : findDuplicate(core.handle, doiNorm, title)
  if (existing)
    return { duplicate: true, paperId: existing }

  const authors = Array.isArray(payload.authors)
    ? (payload.authors as unknown[])
        .map(a => (typeof a === 'string'
          ? [
              ...a.trim(),
            ].slice(0, 300).join('')
          : ''))
        .filter(a => a)
        .slice(0, 50)
    : []

  const saved = insertPaper(core.handle, {
    id: newId(),
    title,
    authors,
    year: payload.year ?? null,
    month: payload.month ?? null,
    day: payload.day ?? null,
    venue: clampMetaStr(payload.venue, 300),
    abstract: clampMetaStr(payload.abstract, 10_000),
    doi: doiNorm,
    url,
    comment: clampMetaStr(payload.comment, 2_000),
    volume: clampMetaStr(payload.volume, 100),
    issue: clampMetaStr(payload.issue, 100),
    pages: clampMetaStr(payload.pages, 100),
    progress: 0,
    createdAt: Date.now(),
  })
  return { paper: saved }
}

/* ---------- BibTeX 引用（联网获取 + 落库） ---------- */

/**
 * @description BibTeX 联网获取超时（本地转换器解析 + 出站抓取的总预算，与网页元数据抓取同量级）。
 */
const BIBTEX_TIMEOUT_MS = 20_000

/**
 * @description 取论文 BibTeX：库内已缓存直接返回；否则按 arXiv ID / DOI 经本地转换器联网获取并落库。
 * @param core 存储根与连接。
 * @param id 论文 id。
 * @param translator 本地转换器服务（懒启动子进程）。
 * @returns bibtex 文本；成功为字符串，无标识符或获取失败为 null 并附 reason。
 * @remarks 联网/解析失败不抛出，仅记日志并返回失败态，避免阻塞交互；成功结果落库供后续直接读取。
 */
export async function fetchBibtex(
  core: Core,
  id: string,
  translator: BibtexTranslator,
): Promise<{ bibtex: string | null, reason?: 'no-id' | 'error', error?: string }> {
  const cached = getPaperBibtex(core.handle, id)
  if (cached)
    return { bibtex: cached }
  const paper = getPaper(core.handle, id)
  if (!paper)
    throw new Error('论文不存在')
  const doi = typeof paper.doi === 'string' && paper.doi
    ? paper.doi
    : null
  const arxivId = typeof paper.url === 'string'
    ? arxivIdFromUrl(paper.url)
    : null
  if (!doi && !arxivId)
    return { bibtex: null, reason: 'no-id' }
  try {
    const bibtex = await translator.bibtexForArticle(
      { doi, arxivId },
      AbortSignal.timeout(BIBTEX_TIMEOUT_MS),
    )
    setPaperBibtex(core.handle, id, bibtex)
    return { bibtex }
  }
  catch (e) {
    const msg = String((e as Error)?.message ?? e)
    log.scope('bibtex').warn(`获取失败: paper=${id}: ${msg}`)
    return { bibtex: null, reason: 'error', error: msg }
  }
}
