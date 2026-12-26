import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { parentPort, workerData } from 'node:worker_threads'
import { hashContent, isSafeRemotePart, lineEndingHashes } from '@main/domains/latex/overleafFiles'
import { isUnsafePathPart } from '@main/infra/core'
import AdmZip from 'adm-zip'

// 同步忽略：隐藏项、系统杂质与常见 LaTeX 编译产物；编译产物本身在独立预览目录，这里兜底手工编译残留
const IGNORED_NAMES = new Set(['.DS_Store', 'Thumbs.db', 'desktop.ini'])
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
function scanFilesRecursive(root: string, localText: Map<string, string[]>): Record<string, string> {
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
      const data = readFileSync(absolute)
      out[rel] = hashContent(data)
      const hashes = lineEndingHashes(rel, data)
      if (hashes.length)
        localText.set(rel, hashes)
    }
  }
  visit(root, '')
  return out
}

// 导入保留完整工程。同步仅暂存两端不同的文件，供预览和确认后下载使用。
const { bytes, dir, root } = workerData as { bytes: Uint8Array, dir: string, root?: string }
const localText = new Map<string, string[]>()
const remoteText = new Map<string, string[]>()
const localFiles = root
  ? scanFilesRecursive(root, localText)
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
    if (root && files[name] === localFiles[name])
      continue
    if (root) {
      const hashes = lineEndingHashes(name, data)
      if (hashes.length)
        remoteText.set(name, hashes)
    }
  }
  mkdirSync(dirname(target), { recursive: true })
  writeFileSync(target, data, { flag: 'wx' })
}
parentPort?.postMessage({
  files,
  localFiles,
  localText,
  remoteText,
})
