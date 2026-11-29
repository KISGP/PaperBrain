import type { ZoteroFile, ZoteroItem } from './scanTypes'
import { tmpdir } from 'node:os'
import { basename, extname, join, resolve, sep } from 'node:path'
import { matchArxivIdInText, normalizeArxivId, normalizeDoi } from '@shared/arxiv/domain'
// Zotero 本地库扫描核心:只读快照 + 四表读取 + 附件文件枚举。主进程与扫描 worker 共用。
import Database from 'better-sqlite3'
import { lstatSync, mkdtempSync, readdirSync, rmSync, statSync } from 'fs-extra'

/** 不参与导入的 Zotero 条目类型(附件/笔记/批注/订阅源条目)。 */
export const excludedTypes = new Set([
  'attachment',
  'note',
  'annotation',
  'feedItem',
])

/**
 * @description 扫描告警输出:本模块同时在主进程与 UtilityProcess 内运行,统一走 console(utility 的 stderr 由宿主日志接管)。
 */
function warn(message: string): void {
  console.warn(`[zotero] ${message}`)
}

/**
 * @description 清理 Zotero 数据库中的文本字段并限制长度。
 * @param value 原始字段值。
 * @param limit 最大字符数。
 * @returns 去除首尾空白的文本；非文本返回空字符串。
 */
export function cleanText(value: unknown, limit = 10_000): string {
  return typeof value === 'string'
    ? value.trim().slice(0, limit)
    : ''
}

/**
 * @description 从 Zotero 日期字段提取有效的年月日。
 * @param value Zotero 日期文本。
 * @returns 可写入论文记录的日期字段。
 */
export function dateParts(value: string): {
  year: number | null
  month: number | null
  day: number | null
} {
  const match = value.match(
    /(?:^|\D)(\d{4})(?:[-/](\d{1,2}))?(?:[-/](\d{1,2}))?/,
  )
  if (!match)
    return { year: null, month: null, day: null }
  const year = Number(match[1])
  const month = match[2]
    ? Number(match[2])
    : null
  const day = match[3]
    ? Number(match[3])
    : null
  return {
    year: year > 0
      ? year
      : null,
    month: month && month <= 12
      ? month
      : null,
    day: day && day <= 31 && month
      ? day
      : null,
  }
}

/**
 * @description 从 Zotero 标识字段和 arXiv 链接提取规范化 arXiv ID。
 * @param fields Zotero 条目字段。
 * @returns 无版本 arXiv ID；未识别时返回空字符串。
 */
export function zoteroArxivId(fields: Record<string, string>): string {
  const labeled = matchArxivIdInText(
    [fields.extra, fields.archiveLocation].filter(Boolean).join('\n'),
  )
  if (labeled)
    return labeled
  const match = (fields.url ?? '').match(
    /arxiv\.org\/(?:abs|pdf)\/(\d{4}\.\d{4,5}(?:v\d+)?)/i,
  )
  return match
    ? normalizeArxivId(match[1])
    : ''
}

/**
 * @description 递归收集快照目录中的普通文件并保留相对层级。
 * @param folder 当前磁盘目录。
 * @param prefix 导入后使用的相对目录前缀。
 * @param out 文件清单累积目标。
 */
function walkFiles(folder: string, prefix: string, out: ZoteroFile[]): void {
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    if (entry.name.startsWith('.'))
      continue
    const fullPath = join(folder, entry.name)
    if (entry.isDirectory()) {
      walkFiles(fullPath, `${prefix}/${entry.name}`, out)
    }
    else if (entry.isFile()) {
      const stat = statSync(fullPath)
      out.push({
        path: `${prefix}/${entry.name}`,
        source: fullPath,
        size: stat.size,
      })
    }
  }
}

/**
 * @description 将 Zotero 附件行解析为可复制的普通文件清单。
 * @param root Zotero 数据目录。
 * @param key 附件所属条目的 Zotero key。
 * @param row 附件数据库行。
 * @returns 可访问的附件文件；外链或缺失文件返回空数组。
 */
function attachmentFiles(
  root: string,
  key: string,
  row: Record<string, unknown>,
): ZoteroFile[] {
  const rawPath = cleanText(row.path, 4096)
  const linkMode = Number(row.linkMode)
  if (!rawPath || linkMode === 2 || linkMode === 3)
    return []
  let filePath: string
  if (rawPath.startsWith('storage:')) {
    // key 来自 Zotero 数据库（仓库外不可信输入）：只接受固定长度字母数字，避免拼出越界路径
    if (!/^[A-Za-z0-9]{8}$/u.test(key))
      return []
    const inside = rawPath.slice('storage:'.length).replace(/[\\/]/g, sep)
    if (
      !inside
      || inside.split(sep).some(part => part === '..' || part.startsWith('.'))
    ) {
      return []
    }
    filePath = resolve(root, 'storage', key, inside)
    const storageRoot = resolve(root, 'storage', key) + sep
    if (!filePath.startsWith(storageRoot))
      return []
  }
  else if (linkMode === 1 && /^[A-Z]:[\\/]|^\\\\|^\//i.test(rawPath)) {
    filePath = resolve(rawPath)
  }
  else {
    return []
  }
  try {
    if (lstatSync(filePath).isFile()) {
      const ext = extname(filePath).toLowerCase()
      const isSnapshot
        = String(row.contentType ?? '').toLowerCase() === 'text/html'
          || ['.html', '.htm'].includes(ext)
      if (isSnapshot && rawPath.startsWith('storage:')) {
        const folder = resolve(root, 'storage', key)
        const files: ZoteroFile[] = []
        walkFiles(folder, 'webpage-snapshot', files)
        if (files.length)
          return files
      }
      return [
        {
          path: isSnapshot
            ? `webpage-snapshot/${basename(filePath)}`
            : basename(filePath),
          source: filePath,
          size: statSync(filePath).size,
        },
      ]
    }
    if (!lstatSync(filePath).isDirectory())
      return []
    const files: ZoteroFile[] = []
    walkFiles(filePath, 'webpage-snapshot', files)
    return files
  }
  catch (error) {
    warn(`附件不可读，跳过: ${filePath}: ${error instanceof Error
      ? error.message
      : String(error)}`)
    return []
  }
}

/**
 * @description 以只读方式打开 Zotero 数据库，并把打开失败转换为可操作的提示。
 * @param path Zotero 数据库路径。
 * @returns 只读数据库连接。
 * @remarks Zotero 运行期间独占数据库，外部只读连接会因锁冲突或 WAL 索引缺失而打开失败；原始错误只写入日志。
 */
function openZoteroDatabase(path: string): Database.Database {
  try {
    return new Database(path, {
      readonly: true,
      fileMustExist: true,
      timeout: 5000,
    })
  }
  catch (error) {
    warn(
      `打开 Zotero 数据库失败: ${path}: ${error instanceof Error
        ? error.message
        : String(error)}`,
    )
    throw new Error('无法打开 Zotero 数据库，请确认已完全退出 Zotero 后重试')
  }
}

/**
 * @description 只读扫描 Zotero 数据目录并返回文献、标签与可用附件清单(无主进程状态)。
 * @param directory Zotero 数据目录。
 * @returns 扫描到的条目列表。
 * @remarks 数据库副本由 SQLite backup 从只读连接生成，以包含 WAL 中已提交内容。
 */
export async function scanZoteroLibraryCore(directory: string): Promise<ZoteroItem[]> {
  const root = resolve(directory)
  const sourcePath = join(root, 'zotero.sqlite')
  if (!lstatSync(sourcePath).isFile())
    throw new Error('所选目录中没有 zotero.sqlite')
  const tempDir = mkdtempSync(join(tmpdir(), 'paperbrain-zotero-'))
  const snapshotPath = join(tempDir, 'zotero.sqlite')
  let source: Database.Database | null = null
  let snapshot: Database.Database | null = null
  try {
    source = openZoteroDatabase(sourcePath)
    source.pragma('query_only = ON')
    await source.backup(snapshotPath)
    source.close()
    source = null
    snapshot = new Database(snapshotPath, {
      readonly: true,
      fileMustExist: true,
    })
    const itemRows = snapshot
      .prepare(
        `
      SELECT i.itemID, i.key, t.typeName
      FROM items i JOIN itemTypes t ON t.itemTypeID = i.itemTypeID
      WHERE t.typeName NOT IN (${[...excludedTypes].map(() => '?').join(',')})
        AND NOT EXISTS (SELECT 1 FROM deletedItems d WHERE d.itemID = i.itemID)
      ORDER BY i.itemID
    `,
      )
      .all(...excludedTypes) as Array<{
      itemID: number
      key: string
      typeName: string
    }>
    const values = new Map<number, Record<string, string>>()
    for (const row of snapshot
      .prepare(
        `
      SELECT d.itemID, f.fieldName, v.value
      FROM itemData d JOIN fieldsCombined f ON f.fieldID = d.fieldID
      JOIN itemDataValues v ON v.valueID = d.valueID
    `,
      )
      .all() as Array<{ itemID: number, fieldName: string, value: string }>) {
      const data = values.get(row.itemID) ?? {}
      data[row.fieldName] = row.value
      values.set(row.itemID, data)
    }
    const creators = new Map<number, string[]>()
    for (const row of snapshot
      .prepare(
        `
      SELECT c.itemID, p.firstName, p.lastName, p.fieldMode
      FROM itemCreators c JOIN creators p ON p.creatorID = c.creatorID
      ORDER BY c.itemID, c.orderIndex
    `,
      )
      .all() as Array<{
      itemID: number
      firstName: string
      lastName: string
      fieldMode: number
    }>) {
      const name = row.fieldMode
        ? row.lastName
        : [row.firstName, row.lastName].filter(Boolean).join(' ')
      if (name) {
        (
          creators.get(row.itemID)
          ?? creators.set(row.itemID, []).get(row.itemID)!
        ).push(name)
      }
    }
    const tags = new Map<number, string[]>()
    for (const row of snapshot
      .prepare(
        `
      SELECT it.itemID, t.name FROM itemTags it JOIN tags t ON t.tagID = it.tagID
      ORDER BY it.itemID, t.name
    `,
      )
      .all() as Array<{ itemID: number, name: string }>) {
      (tags.get(row.itemID) ?? tags.set(row.itemID, []).get(row.itemID)!).push(
        row.name,
      )
    }
    const attachments = new Map<number, ZoteroFile[]>()
    for (const row of snapshot
      .prepare(
        `
      SELECT a.parentItemID, a.itemID, i.key, a.linkMode, a.contentType, a.path
      FROM itemAttachments a JOIN items i ON i.itemID = a.itemID
      WHERE a.parentItemID IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM deletedItems d WHERE d.itemID = a.itemID)
      ORDER BY a.parentItemID, a.itemID
    `,
      )
      .all() as Array<
      Record<string, unknown> & { parentItemID: number, key: string }
    >) {
      const files = attachmentFiles(root, row.key, row)
      const current = attachments.get(row.parentItemID) ?? []
      current.push(...files)
      attachments.set(row.parentItemID, current)
    }
    return itemRows.flatMap((row) => {
      const fields = values.get(row.itemID) ?? {}
      const title = cleanText(fields.title, 500)
      if (!title)
        return []
      const date = dateParts(fields.date ?? '')
      const metadata = {
        title,
        authors: creators.get(row.itemID) ?? [],
        ...date,
        venue: cleanText(
          fields.publicationTitle
          || fields.conferenceName
          || fields.bookTitle
          || fields.institution,
          300,
        ),
        abstract: cleanText(fields.abstractNote),
        doi: normalizeDoi(cleanText(fields.DOI, 500)),
        arxivId: zoteroArxivId(fields),
        url: cleanText(fields.url, 2048),
        volume: cleanText(fields.volume, 100),
        issue: cleanText(fields.issue, 100),
        pages: cleanText(fields.pages, 100),
      }
      return [
        {
          id: String(row.itemID),
          key: row.key,
          itemType: row.typeName,
          metadata,
          tags: tags.get(row.itemID) ?? [],
          files: attachments.get(row.itemID) ?? [],
        },
      ]
    })
  }
  finally {
    try {
      source?.close()
    }
    catch { /* 已关闭 */ }
    try {
      snapshot?.close()
    }
    catch { /* 已关闭 */ }
    try {
      rmSync(tempDir, { recursive: true, force: true })
    }
    catch { /* 临时目录残留由系统清理 */ }
  }
}
