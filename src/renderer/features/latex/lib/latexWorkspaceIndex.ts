import { logger } from '@renderer/lib/logger'
import { type LatexWorkspaceEntry } from '@shared/types'
import { bibtexParser } from 'latex-utensils'
import { analyzeLatex, type LatexAnalysis, type LatexLabelEntry } from './latexAnalysis'

/**
 * @description 单个 .bib 文件的文献键条目。
 */
export interface LatexBibKeyEntry {
  key: string
  title: string
}

/**
 * @description 聚合视图里的一条 label（带来源文件）。
 */
export interface WorkspaceLabelRef {
  fileName: string
  label: LatexLabelEntry
}

/**
 * @description 聚合视图里的一条 bib 键（带来源文件）。
 */
export interface WorkspaceBibKeyRef {
  fileName: string
  entry: LatexBibKeyEntry
}

interface WorkspaceFileIndex {
  labels: LatexLabelEntry[]
  bibKeys: LatexBibKeyEntry[]
}

// 每个 LaTeX 工作区是独立渲染进程，模块级单例即单工作区状态。
let workspaceRoot = ''
let workspaceFiles: LatexWorkspaceEntry[] = []
const fileEntries = new Map<string, WorkspaceFileIndex>()
const analysisCache = new Map<string, LatexAnalysis>()

/**
 * @description 绑定工作区；换工作区时清空既有索引与缓存。
 */
export function setLatexWorkspaceContext(root: string): void {
  if (workspaceRoot === root)
    return
  workspaceRoot = root
  workspaceFiles = []
  fileEntries.clear()
  analysisCache.clear()
}

/**
 * @description 同步工作区文件清单（路径补全消费）。
 */
export function setLatexWorkspaceFiles(files: LatexWorkspaceEntry[]): void {
  workspaceFiles = files
}

/**
 * @description 读取工作区文件清单。
 */
export function getLatexWorkspaceFiles(): LatexWorkspaceEntry[] {
  return workspaceFiles
}

/**
 * @description 更新单文件的索引与解析缓存；.bib 提取文献键，.tex 提取 label，其余源文件只缓存分析。
 * @param fileName 工作区内相对路径。
 * @param content 文件内容（编辑缓冲区内容优先于磁盘）。
 * @param analysis 已算好的分析结果；缺省时内部解析。
 */
export function updateLatexFileIndex(fileName: string, content: string, analysis?: LatexAnalysis): void {
  let fileAnalysis = analysis
  if (fileName.toLowerCase().endsWith('.bib')) {
    fileEntries.set(fileName, {
      labels: [],
      bibKeys: parseBibKeys(content),
    })
    return
  }
  if (!fileAnalysis)
    fileAnalysis = analyzeLatex(content, message => logger().error(message))
  analysisCache.set(fileName, fileAnalysis)
  fileEntries.set(fileName, {
    labels: fileName.toLowerCase().endsWith('.tex')
      ? fileAnalysis.labels
      : [],
    bibKeys: [],
  })
}

/**
 * @description 移除文件的索引与缓存（文件被删除时调用）。
 */
export function removeLatexFileIndex(fileName: string): void {
  fileEntries.delete(fileName)
  analysisCache.delete(fileName)
}

/**
 * @description 重命名/移动文件的索引与缓存键。
 */
export function renameLatexFileIndex(oldName: string, newName: string): void {
  const entry = fileEntries.get(oldName)
  if (entry) {
    fileEntries.delete(oldName)
    fileEntries.set(newName, entry)
  }
  const analysis = analysisCache.get(oldName)
  if (analysis) {
    analysisCache.delete(oldName)
    analysisCache.set(newName, analysis)
  }
}

/**
 * @description 聚合全工作区 label 视图。
 */
export function getWorkspaceLabelRefs(): WorkspaceLabelRef[] {
  const out: WorkspaceLabelRef[] = []
  for (const [fileName, entry] of fileEntries) {
    for (const label of entry.labels)
      out.push({ fileName, label })
  }
  return out
}

/**
 * @description 聚合全工作区 bib 键视图。
 */
export function getWorkspaceBibKeyRefs(): WorkspaceBibKeyRef[] {
  const out: WorkspaceBibKeyRef[] = []
  for (const [fileName, entry] of fileEntries) {
    for (const bibKey of entry.bibKeys)
      out.push({ fileName, entry: bibKey })
  }
  return out
}

/**
 * @description 读取文件的最近一次分析缓存（补全的数学模式判定等消费）。
 */
export function getCachedLatexAnalysis(fileName: string): LatexAnalysis | undefined {
  return analysisCache.get(fileName)
}

/**
 * @description 解析 .bib 文本抽取文献键与标题；解析失败降级为正则抽取，记日志。
 */
function parseBibKeys(content: string): LatexBibKeyEntry[] {
  try {
    const ast = bibtexParser.parse(content)
    const out: LatexBibKeyEntry[] = []
    for (const entry of ast.content) {
      if (!('internalKey' in entry) || typeof entry.internalKey !== 'string' || entry.internalKey.length === 0)
        continue
      out.push({
        key: entry.internalKey,
        title: extractBibTitle(entry.content),
      })
    }
    return out
  }
  catch (error) {
    logger().error(`[latex] .bib 解析失败，降级正则抽取: ${String((error as Error)?.message ?? error)}`)
    const keys: LatexBibKeyEntry[] = []
    const re = /@\w+\s*\{\s*([^,\s]+)\s*,/g
    for (;;) {
      const match = re.exec(content)
      if (!match)
        break
      if (['string', 'preamble'].includes(match[1].toLowerCase()))
        continue
      keys.push({ key: match[1], title: '' })
    }
    return keys
  }
}

/**
 * @description 从 bib 条目的字段列表抽取 title 字段文本；字段名不区分大小写。
 */
function extractBibTitle(fields: unknown): string {
  if (!Array.isArray(fields))
    return ''
  for (const field of fields) {
    const node = field as { name?: string, value?: unknown }
    if (typeof node?.name === 'string' && node.name.toLowerCase() === 'title')
      return bibValueText(node.value).trim()
  }
  return ''
}

/**
 * @description 把 bib 字段值（text_string/number/abbreviation/concat）摊平为文本。
 */
function bibValueText(value: unknown): string {
  const node = value as { kind?: string, content?: unknown }
  if (!node?.kind)
    return ''
  if (node.kind === 'concat' && Array.isArray(node.content))
    return node.content.map(child => bibValueText(child)).join('')
  if (typeof node.content === 'string')
    return node.content
  if (typeof node.content === 'number')
    return String(node.content)
  return ''
}
