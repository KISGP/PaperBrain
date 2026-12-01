import type { ZoteroImportResult, ZoteroScanResult, ZoteroSelection } from '@shared/zotero'
import type { Core } from '../../infra/core'
import type { ZoteroItem } from './scanTypes'
import { randomUUID } from 'node:crypto'
import { extname, join, resolve } from 'node:path'
import { normalizeDoi } from '@shared/arxiv/domain'
// Zotero 本地文库扫描导入编排：扫描数据由 UtilityProcess 产出，导入按扫描令牌选择复制。
import {
  copyFile,
  existsSync,
  lstatSync,
  mkdirSync,
  rmSync,
} from 'fs-extra'
import { attachmentPath, resolveFolder } from '../../infra/paths'
import * as attachments from '../attachments'
import { mergeServerChanges } from '../merge/merge'
import * as papers from '../papers'
import * as settingsRepo from '../settings/service'
import { scanZoteroInWorker } from './scanClient'
import { cleanText } from './scanCore'

interface Scan { root: string, items: ZoteroItem[], createdAt: number }

const scans = new Map<string, Scan>()
const fieldNames = [
  'title',
  'authors',
  'year',
  'month',
  'venue',
  'abstract',
  'doi',
  'url',
  'volume',
  'issue',
  'pages',
] as const

/**
 * @description 将附件相对路径片段转换为安全文件名。
 * @param value 原始路径片段。
 * @returns 不含 Windows 保留字符的文件名。
 */
function safeFilePart(value: string): string {
  const result = value
    .replace(/[<>:"/\\|?*\u0000-\u001F]/g, '_')
    .replace(/[. ]+$/g, '')
    .trim()
  return result && result !== '.' && result !== '..'
    ? result
    : 'attachment'
}

/**
 * @description 规范化论文标题以进行精确重复匹配。
 * @param title 原始标题。
 * @returns 小写且空白规整的标题键。
 */
function titleKey(title: unknown): string {
  return String(title ?? '')
    .toLocaleLowerCase()
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * @description 标题索引中的候选论文。
 */
interface PaperTitleCandidate { id: string, title: string, doi: string | null }
/**
 * @description 按规范化标题与论文 id 建立的索引。
 */
interface PaperTitleIndex {
  byTitle: Map<string, PaperTitleCandidate[]>
  keyById: Map<string, string>
}

/**
 * @description 建立 PaperBrain 论文的规范化标题索引。
 * @param core 存储上下文。
 * @returns 标题索引。
 */
function paperTitleIndex(core: Core): PaperTitleIndex {
  const index: PaperTitleIndex = {
    byTitle: new Map(),
    keyById: new Map(),
  }
  for (const paper of papers.allPapers(core.handle) as Array<{
    id: string
    title?: string
    doi?: string | null
  }>) {
    updateTitleIndex(index, {
      id: paper.id,
      title: String(paper.title ?? ''),
      doi: paper.doi ?? null,
    })
  }
  return index
}

/**
 * @description 写入或更新标题索引中的单条候选。
 * @param index 标题索引。
 * @param candidate 候选论文。
 */
function updateTitleIndex(index: PaperTitleIndex, candidate: PaperTitleCandidate): void {
  const previousKey = index.keyById.get(candidate.id)
  if (previousKey) {
    const previous = index.byTitle.get(previousKey)?.filter(item => item.id !== candidate.id) ?? []
    if (previous.length)
      index.byTitle.set(previousKey, previous)
    else index.byTitle.delete(previousKey)
    index.keyById.delete(candidate.id)
  }
  const key = titleKey(candidate.title)
  if (!key)
    return
  const candidates = index.byTitle.get(key) ?? []
  candidates.push(candidate)
  index.byTitle.set(key, candidates)
  index.keyById.set(candidate.id, key)
}

/**
 * @description 按规范化标题匹配论文，并应用 DOI 冲突规则。
 * @param index 标题索引。
 * @param title 待匹配标题。
 * @param doi 待匹配 DOI；空值表示来源无 DOI。
 * @returns 命中的候选；无匹配返回 null。
 */
function titleDuplicate(
  index: PaperTitleIndex,
  title: unknown,
  doi: string | null,
): PaperTitleCandidate | null {
  const key = titleKey(title)
  if (!key)
    return null
  const doiKey = normalizeDoi(doi ?? '').toLowerCase()
  return (
    index.byTitle.get(key)?.find((candidate) => {
      const candidateDoi = normalizeDoi(candidate.doi ?? '').toLowerCase()
      return !doiKey || !candidateDoi || candidateDoi === doiKey
    }) ?? null
  )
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
  const existingTitles = paperTitleIndex(core)
  const items = await scanZoteroInWorker(root)
  const scanId = randomUUID()
  // 同目录旧扫描被新扫描取代即释放(全量条目在内存,滞留无意义);其余目录的孤儿按 60 分钟上限兜底
  for (const [id, scan] of scans) {
    if (resolve(scan.root) === root || Date.now() - scan.createdAt > 60 * 60 * 1000)
      scans.delete(id)
  }
  scans.set(scanId, {
    root,
    items,
    createdAt: Date.now(),
  })
  return {
    scanId,
    directory: root,
    papers: items.map((item) => {
      const doi = normalizeDoi(cleanText(item.metadata.doi)) || null
      const doiDuplicate = settingsRepo.findDuplicate(core.handle, doi)
      const titleMatch = titleDuplicate(existingTitles, item.metadata.title, doi)
      const duplicateId = doiDuplicate ?? titleMatch?.id
      const duplicate = duplicateId
        ? (papers.getPaper(core.handle, duplicateId))
        : null
      return {
        id: item.id,
        itemType: item.itemType,
        title: item.metadata.title,
        metadata: item.metadata,
        authors: item.metadata.authors,
        year: item.metadata.year,
        venue: item.metadata.venue,
        doi: item.metadata.doi,
        tags: item.tags,
        attachments: item.files.map(({ path, size }) => ({ path, size })),
        duplicate: duplicateId && duplicate
          ? {
              id: duplicateId,
              title: typeof duplicate.title === 'string'
                ? duplicate.title
                : null,
              match: doiDuplicate ? 'doi' : 'title',
              fields: Object.fromEntries(
                fieldNames.map(field => [field, duplicate[field] ?? null]),
              ),
            }
          : null,
      }
    }),
    attachmentCount: items.reduce((sum, item) => sum + item.files.length, 0),
  }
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
  const byId = new Map(scan.items.map(item => [item.id, item]))
  const existingTitles = paperTitleIndex(core)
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
  for (let index = 0; index < selected.length; index++) {
    const selection = selected[index]
    const item = byId.get(String(selection.id))
    if (!item) {
      result.failed++
      result.errors.push('扫描结果中找不到所选文献')
      continue
    }
    const doi = normalizeDoi(cleanText(item.metadata.doi)) || null
    const duplicateId = selection.asNew
      ? null
      : (settingsRepo.findDuplicate(core.handle, doi)
        ?? titleDuplicate(existingTitles, item.metadata.title, doi)?.id
        ?? null)
    let paperId = duplicateId ?? ''
    let created = false
    try {
      if (!paperId) {
        const added = papers.addPaper(core, {
          ...item.metadata,
          arxiv_id: item.metadata.arxivId,
        }, selection.asNew)
        if (added && typeof added === 'object' && 'paper' in added) {
          paperId = String(
            (added as { paper?: { id?: string } }).paper?.id ?? '',
          )
          created = Boolean(paperId)
        }
        else if (added && typeof added === 'object' && 'paperId' in added) {
          paperId = String((added as { paperId?: string }).paperId ?? '')
        }
      }
      if (!paperId)
        throw new Error('创建论文失败')
      const paper = papers.getPaper(core.handle, paperId)
      if (!paper)
        throw new Error('目标论文不存在')
      const existingTagIds = Array.isArray(paper?.tagIds)
        ? (paper.tagIds as string[])
        : []
      const mergedTagIds = [...existingTagIds]
      for (const tagName of item.tags) {
        const tag = papers.addTag(core.handle, tagName) as { id?: string }
        if (tag.id && !mergedTagIds.includes(tag.id))
          mergedTagIds.push(tag.id)
      }
      if (duplicateId) {
        const incoming: Record<string, unknown> = {}
        for (const field of fieldNames) {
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
          papers.updatePaperFields(core, paperId, patch)
      }
      else if (mergedTagIds.length !== existingTagIds.length) {
        papers.updatePaperFields(core, paperId, { tags: mergedTagIds })
      }
      const folder = resolveFolder(core, paperId)
      const zoteroFolder = join(folder, 'Zotero')
      mkdirSync(zoteroFolder, { recursive: true })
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
          let name = `Zotero/${parts.join('/')}`
          let target = attachmentPath(core, paperId, name)
          if (existsSync(target)) {
            const ext = extname(parts.at(-1) ?? '')
            const stem = (parts.at(-1) ?? 'attachment').slice(
              0,
              ext
                ? -ext.length
                : undefined,
            )
            let suffix = 1
            do {
              const alternative = `${stem} (${suffix++})${ext}`
              name = `Zotero/${[
                ...parts.slice(0, -1),
                alternative,
              ].join('/')}`
              target = attachmentPath(core, paperId, name)
            } while (existsSync(target))
          }
          mkdirSync(join(target, '..'), { recursive: true })
          try {
            await copyFile(source.source, target, 0)
          }
          catch (error) {
            // 复制中断可能留下半成品；清掉后再上抛，避免被附件发现逻辑登记
            rmSync(target, { force: true })
            throw error
          }
          try {
            attachments.insertAttachment(
              core.handle,
              paperId,
              extname(target).slice(1).toLowerCase(),
              name,
            )
            result.files++
          }
          catch (error) {
            rmSync(target, { force: true })
            throw error
          }
        }
        catch (error) {
          result.failed++
          result.errors.push(
            `${item.metadata.title} · ${selectedPath}: ${String((error as Error)?.message ?? error)}`,
          )
        }
      }
      if (duplicateId) {
        result.merged++
      }
      else {
        result.imported++
      }
      const indexed = papers.getPaper(core.handle, paperId) as
        | { id: string, title?: string, doi?: string | null }
        | null
      if (indexed) {
        updateTitleIndex(existingTitles, {
          id: paperId,
          title: String(indexed.title ?? ''),
          doi: indexed.doi ?? null,
        })
      }
      if (!result.paperIds.includes(paperId))
        result.paperIds.push(paperId)
    }
    catch (error) {
      result.failed++
      result.errors.push(
        `${item.metadata.title}: ${String((error as Error)?.message ?? error)}`,
      )
      if (created && !result.paperIds.includes(paperId))
        result.paperIds.push(paperId)
    }
    onProgress(index + 1, selected.length, String(item.metadata.title))
  }
  scans.delete(scanId)
  return result
}
