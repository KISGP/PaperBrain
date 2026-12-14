/**
 * @description Zotero 本地文库扫描导入编排：扫描数据由 UtilityProcess 产出，导入按扫描令牌选择复制。
 */

import { randomUUID } from 'node:crypto'
import { dirname, join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { inflate } from 'node:zlib'
import { copyNamedAttachment } from '@main/domains/attachments'
import { addPaper, addTag, createDuplicateIndex, getPaper, updatePaper, userTagIdsOf } from '@main/domains/papers'
import { scanZoteroInWorker } from '@main/domains/zotero/scanClient'
import { cleanText } from '@main/domains/zotero/scanCore'
import { type ZoteroBatch, type ZoteroItem } from '@main/domains/zotero/scanTypes'
import { forEachConcurrent } from '@main/infra/concurrent'
import { type Core } from '@main/infra/core'
import { mergeServerChanges } from '@main/infra/merge/merge'
import { attachmentPath } from '@main/infra/paths'
import { normalizeDoi } from '@shared/arxiv/domain'
import { sanitizeFileBase } from '@shared/lib/sanitize'
import { ZOTERO_MERGE_FIELDS, type ZoteroImportResult, type ZoteroScanResult, type ZoteroSelection } from '@shared/zotero'
import {
  existsSync,
  lstatSync,
  mkdirSync,
} from 'fs-extra'

interface Scan {
  root: string
  batches: ZoteroBatch[]
  duplicateIndex?: ReturnType<typeof createDuplicateIndex>
  expiry: NodeJS.Timeout
}

const decompress = promisify(inflate)

/**
 * @description 从扫描进程产生的压缩批次还原条目。
 */
async function unpack(batch: ZoteroBatch): Promise<ZoteroItem[]> {
  return JSON.parse((await decompress(batch.data)).toString()) as ZoteroItem[]
}

const scans = new Map<string, Scan>()

/**
 * @description 将附件相对路径片段转换为安全文件名。
 * @param value 原始路径片段。
 * @returns 不含 Windows 保留字符的文件名。
 */
function safeFilePart(value: string): string {
  const result = sanitizeFileBase(value)
  return result && result !== '.' && result !== '..'
    ? result
    : 'attachment'
}

/**
 * @description 只读扫描 Zotero 数据目录并返回文献、标签与可用附件清单。
 * @param core 读取 PaperBrain 现有论文索引的核心服务。
 * @param directory Zotero 数据目录。
 * @returns 渲染层扫描摘要及一次性导入令牌。
 * @remarks 四表读取与附件目录枚举在 UtilityProcess 内完成，大库扫描不冻结主进程；
 *   数据库副本由 SQLite backup 从只读连接生成，以包含 WAL 中已提交内容；扫描结果保存在主进程内存。
 */
export async function scanZoteroDirectory(
  core: Core,
  directory: string,
): Promise<ZoteroScanResult> {
  const root = resolve(directory)
  const sourcePath = join(root, 'zotero.sqlite')
  if (!existsSync(sourcePath) || !lstatSync(sourcePath).isFile())
    throw new Error('所选目录中没有 zotero.sqlite')
  const batches = await scanZoteroInWorker(root)
  const scanId = randomUUID()
  for (const [id, scan] of scans) {
    if (scan.root === root) {
      clearTimeout(scan.expiry)
      scans.delete(id)
    }
  }
  const expiry = setTimeout(() => scans.delete(scanId), 60 * 60 * 1000)
  expiry.unref()
  scans.set(scanId, { root, batches, expiry })
  return {
    scanId,
    directory: root,
    batchCount: batches.length,
    attachmentCount: batches.reduce((sum, batch) => sum + batch.attachments, 0),
    papers: batches.length
      ? await readZoteroPage(core, scanId, 0)
      : [],
  }
}

/**
 * @description 分批匹配重复项，扫描源路径仅保留在主进程。
 */
export async function readZoteroPage(core: Core, scanId: string, page: number): Promise<ZoteroScanResult['papers']> {
  const scan = scans.get(scanId)
  if (!scan || !Number.isInteger(page) || !scan.batches[page])
    throw new Error('扫描结果已过期或批次无效')
  const items = await unpack(scan.batches[page])
  const duplicateIndex = scan.duplicateIndex ??= createDuplicateIndex(core)
  if (page === scan.batches.length - 1)
    scan.duplicateIndex = undefined
  return items.map((item) => {
    const doi = normalizeDoi(cleanText(item.metadata.doi)) || null
    const matched = duplicateIndex.match(doi, item.metadata.title)
    const duplicate = matched
      ? (getPaper(core.handle, matched.id))
      : null
    return {
      id: item.id,
      itemType: item.itemType,
      metadata: item.metadata,
      tags: item.tags,
      attachments: item.files.map(({ path, size }) => ({ path, size })),
      duplicate: matched && duplicate
        ? {
            id: matched.id,
            title: typeof duplicate.title === 'string'
              ? duplicate.title
              : null,
            match: matched.match,
            fields: Object.fromEntries(
              ZOTERO_MERGE_FIELDS.map(field => [field, duplicate[field] ?? null]),
            ),
          }
        : null,
    }
  })
}

/**
 * @description 导入用户选择的 Zotero 文献、标签与文件附件。
 * @param core PaperBrain 存储上下文。
 * @param scanId 扫描令牌。
 * @param selections 每条文献的选中附件相对路径与重复字段决策。
 * @returns 导入、新建、合并、跳过和失败计数及受影响论文 id。
 * @remarks 只读取扫描令牌登记的源路径；附件统一复制到目标论文的 Zotero 子目录。
 */
export async function importZoteroSelection(
  core: Core,
  scanId: string,
  selections: ZoteroSelection[],
  onProgress: (completed: number, total: number, title: string) => void,
): Promise<ZoteroImportResult> {
  const scan = scans.get(scanId)
  if (!scan)
    throw new Error('扫描结果已过期，请重新扫描 Zotero 目录')
  const byId = new Map<string, number>()
  scan.batches.forEach((batch, page) => {
    for (const id of batch.ids)
      byId.set(id, page)
  })
  let currentPage = -1
  let rows = new Map<string, ZoteroItem>()
  const duplicateIndex = createDuplicateIndex(core)
  const result = {
    imported: 0,
    merged: 0,
    skipped: 0,
    failed: 0,
    files: 0,
    paperIds: [] as string[],
    errors: [] as string[],
  }
  const selected = selections.filter(selection =>
    byId.has(String(selection.id)),
  )
  const writeEntry = core.handle.raw.transaction((item: ZoteroItem, selection: ZoteroSelection) => {
    const doi = normalizeDoi(cleanText(item.metadata.doi)) || null
    const duplicateId = selection.asNew
      ? null
      : (duplicateIndex.match(doi, item.metadata.title)?.id ?? null)
    let paperId = duplicateId ?? ''
    if (!paperId) {
      const added = addPaper(core, {
        ...item.metadata,
        arxiv_id: item.metadata.arxivId,
      }, selection.asNew)
      if (added && typeof added === 'object' && 'paper' in added) {
        paperId = String(
          (added as { paper?: { id?: string } }).paper?.id ?? '',
        )
      }
      else if (added && typeof added === 'object' && 'paperId' in added) {
        paperId = String((added as { paperId?: string }).paperId ?? '')
      }
    }
    if (!paperId)
      throw new Error('创建论文失败')
    const paper = getPaper(core.handle, paperId)
    if (!paper)
      throw new Error('目标论文不存在')
    const existingTagIds = userTagIdsOf(core.handle, paperId)
    const mergedTagIds = [...existingTagIds]
    for (const tagName of item.tags) {
      const tag = addTag(core.handle, tagName) as { id?: string }
      if (tag.id && !mergedTagIds.includes(tag.id))
        mergedTagIds.push(tag.id)
    }
    if (duplicateId) {
      const incoming: Record<string, unknown> = {}
      for (const field of ZOTERO_MERGE_FIELDS) {
        if (
          selection.fields?.[field] === 'zotero'
          && item.metadata[field] != null
        ) {
          incoming[field] = item.metadata[field]
        }
      }
      const base = { ...paper, tags: existingTagIds }
      const remote = {
        ...base,
        ...incoming,
        tags: mergedTagIds,
      }
      const merged = mergeServerChanges([
        {
          recordId: paperId,
          base,
          local: base,
          remote,
        },
      ])
      if (merged.conflicts.length)
        throw new Error('Zotero 导入字段与文库合并失败')
      const patch = merged.changes[0]?.toLocal
      if (patch && Object.keys(patch).length)
        updatePaper(core, paperId, patch)
    }
    else if (mergedTagIds.length !== existingTagIds.length) {
      updatePaper(core, paperId, { tags: mergedTagIds })
    }
    return { paperId, duplicateId }
  })

  const copyFiles = async (paperId: string, item: ZoteroItem, selection: ZoteroSelection) => {
    const allowedFiles = new Map(item.files.map(file => [file.path, file]))
    for (const selectedPath of selection.files ?? []) {
      const source = allowedFiles.get(selectedPath)
      if (!source) {
        result.failed++
        result.errors.push(`${item.metadata.title}: 附件选择无效`)
        continue
      }
      try {
        if (!existsSync(source.source) || !lstatSync(source.source).isFile())
          throw new Error('源文件不可用')
        const parts = source.path.split(/[\\/]/).map(safeFilePart)
        if (parts.includes('..'))
          throw new Error('附件路径非法')
        const name = `Zotero/${parts.join('/')}`
        mkdirSync(dirname(attachmentPath(core, paperId, name)), { recursive: true })
        await copyNamedAttachment(core, paperId, name, source.source)
        result.files++
      }
      catch (error) {
        result.failed++
        result.errors.push(
          `${item.metadata.title} · ${selectedPath}: ${String((error as Error)?.message ?? error)}`,
        )
      }
    }
  }

  const importedIds = new Set<string>()
  for (let start = 0; start < selected.length; start += 32) {
    const batch: Array<{ item: ZoteroItem, selection: ZoteroSelection }> = []
    for (const selection of selected.slice(start, start + 32)) {
      const page = byId.get(String(selection.id))!
      if (page !== currentPage) {
        rows = new Map((await unpack(scan.batches[page])).map(item => [item.id, item]))
        currentPage = page
      }
      const item = rows.get(String(selection.id))
      if (item) {
        batch.push({ item, selection })
      }
      else {
        result.failed++
        result.errors.push('扫描结果中找不到所选文献')
      }
    }
    // 同一篇论文的附件按选择顺序分配名称，跨论文并行复制。事务内不等待文件操作。
    const copies = new Map<string, typeof batch>()
    core.handle.raw.transaction(() => {
      for (const { item, selection } of batch) {
        try {
          const { paperId, duplicateId } = writeEntry(item, selection)
          if (duplicateId) {
            result.merged++
          }
          else {
            result.imported++
          }
          const indexed = getPaper(core.handle, paperId) as
            | { id: string, title?: string, doi?: string | null }
            | null
          if (indexed) {
            duplicateIndex.add({
              id: paperId,
              title: String(indexed.title ?? ''),
              doi: indexed.doi ?? null,
            })
          }
          importedIds.add(paperId)
          const group = copies.get(paperId) ?? []
          group.push({ item, selection })
          copies.set(paperId, group)
        }
        catch (error) {
          if (!core.handle.raw.inTransaction)
            throw error
          result.failed++
          result.errors.push(`${item.metadata.title}: ${String((error as Error)?.message ?? error)}`)
        }
      }
    })()
    await forEachConcurrent([...copies], 4, async ([paperId, entries]) => {
      for (const { item, selection } of entries)
        await copyFiles(paperId, item, selection)
    })
    onProgress(Math.min(start + 32, selected.length), selected.length, String(batch.at(-1)?.item.metadata.title ?? ''))
    await new Promise<void>(resolveBatch => setImmediate(resolveBatch))
  }
  result.paperIds = [...importedIds]
  clearTimeout(scan.expiry)
  scans.delete(scanId)
  return result
}
