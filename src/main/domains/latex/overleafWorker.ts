import { isUtf8 } from 'node:buffer'
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { parentPort, workerData } from 'node:worker_threads'
import { type AttachmentDigests, hashContent, isSafeRemotePart, lineEndingHashes } from '@main/domains/latex/overleafFiles'
import { OverleafSources } from '@main/domains/latex/overleafMerge'
import { isUnsafePathPart } from '@main/infra/core'
import { fileVersion } from '@main/infra/files/version'
import AdmZip from 'adm-zip'

// 同步忽略：隐藏项、系统杂质与常见 LaTeX 编译产物；编译产物本身在独立预览目录，这里兜底手工编译残留
const IGNORED_NAMES = new Set(['.DS_Store', 'Thumbs.db', 'desktop.ini'])
const sources = new OverleafSources()
const blank = new Set<string>()

/**
 * @description 空白保护独立于合并原文的扩展名和容量限制。
 */
function recordSource(path: string, hash: string, data: Buffer): void {
  if (!data.length || (!data.includes(0) && isUtf8(data) && !data.toString('utf8').trim()))
    blank.add(hash)
  sources.add(path, hash, data)
}
const IGNORED_EXTENSIONS = new Set([
  'aux',
  'log',
  'out',
  'toc',
  'lof',
  'lot',
  'bbl',
  'blg',
  'fls',
  'fdb_latexmk',
  'xdv',
  'gz',
])

/**
 * @description 判断扫描条目是否命中同步忽略规则。
 */
function isIgnoredEntry(name: string, directory: boolean): boolean {
  if (name.startsWith('.'))
    return true
  if (directory)
    return false
  if (IGNORED_NAMES.has(name))
    return true
  if (name.endsWith('.synctex.gz'))
    return true
  return IGNORED_EXTENSIONS.has(name.split('.').pop()?.toLowerCase() ?? '')
}

/**
 * @description 递归扫描目录，返回相对路径 → 内容哈希（路径正斜杠、应用忽略规则）。
 */
function scanFilesRecursive(root: string, localText: Map<string, string[]>, previous: AttachmentDigests, digests: AttachmentDigests): Record<string, string> {
  const out: Record<string, string> = Object.create(null) as Record<string, string>
  const visit = (dir: string, prefix: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isSymbolicLink())
        continue
      const rel = prefix
        ? `${prefix}/${entry.name}`
        : entry.name
      const absolute = join(dir, entry.name)
      if (entry.isDirectory()) {
        if (!isIgnoredEntry(entry.name, true))
          visit(absolute, rel)
        continue
      }
      if (!entry.isFile() || isIgnoredEntry(entry.name, false))
        continue
      const version = /\.(?:pdf|png|jpg|jpeg|eps|tiff?|webp|zip)$/i.test(rel)
        ? fileVersion(absolute)
        : undefined
      const cached = previous.get(rel)
      if (version && cached?.version === version) {
        out[rel] = cached.hash
        digests.set(rel, cached)
        continue
      }
      const data = readFileSync(absolute)
      out[rel] = hashContent(data)
      recordSource(rel, out[rel], data)
      if (version && data.length >= 256 * 1024 && !blank.has(out[rel]) && fileVersion(absolute) === version)
        digests.set(rel, { version, hash: out[rel] })
      const hashes = lineEndingHashes(rel, data)
      if (hashes.length)
        localText.set(rel, hashes)
    }
  }
  visit(root, '')
  return out
}

// 导入保留完整工程。同步仅暂存两端不同的文件，供预览和确认后下载使用。
const { bytes, dir, root, previous } = workerData as {
  bytes: Uint8Array
  dir: string
  root?: string
  previous: AttachmentDigests
}
const digests: AttachmentDigests = new Map()
const localText = new Map<string, string[]>()
const remoteText = new Map<string, string[]>()
const localFiles = root
  ? scanFilesRecursive(root, localText, previous, digests)
  : {}
const files: Record<string, string> = Object.create(null) as Record<string, string>
const zip = new AdmZip(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength))
const seen = new Set<string>()
for (const entry of zip.getEntries()) {
  const name = entry.entryName.replaceAll('\\', '/').replace(/\/$/, '')
  const parts = name.split('/')
  if (parts.some(part => !isSafeRemotePart(part) || (!root && isUnsafePathPart(part))))
    throw new Error(`Overleaf 项目包含无效的文件路径：${entry.entryName}`)
  const ignored = parts.some((part, index) => isIgnoredEntry(part, entry.isDirectory || index < parts.length - 1))
  if (root && ignored)
    continue
  const target = join(dir, ...parts)
  if (entry.isDirectory) {
    if (!root)
      mkdirSync(target, { recursive: true })
    continue
  }
  if (seen.has(name.toLowerCase()))
    throw new Error(`Overleaf 项目包含重名文件：${name}`)
  seen.add(name.toLowerCase())
  const data = entry.getData()
  if (!ignored) {
    files[name] = hashContent(data)
    recordSource(name, files[name], data)
    if (root && files[name] === localFiles[name])
      continue
    const hashes = lineEndingHashes(name, data)
    if (hashes.length)
      remoteText.set(name, hashes)
  }
  mkdirSync(dirname(target), { recursive: true })
  writeFileSync(target, data, { flag: 'wx' })
}
parentPort?.postMessage({
  blank,
  texts: sources.texts,
  digests,
  files,
  localFiles,
  localText,
  remoteText,
})
