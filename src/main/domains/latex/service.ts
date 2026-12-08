import { type ChildProcess, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { basename, dirname, extname, isAbsolute, join, parse, relative, resolve, sep } from 'node:path'
import { createInterface } from 'node:readline'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { stripVTControlCharacters, TextDecoder } from 'node:util'
import { inflateRawSync } from 'node:zlib'
import { deleteAttachmentRow, getAttachmentByItem, insertAttachment, listAttachmentRows } from '@main/domains/attachments'
import { querySynctexSourceHit } from '@main/domains/latex/synctex'
import { getPaper } from '@main/domains/papers'
import { getSettings } from '@main/domains/settings'
import { type Core, type Emitter } from '@main/infra/core'
import { latexOverleafBindings } from '@main/infra/db/drizzle'
import { attachmentPath, resolveFolder } from '@main/infra/paths'
import { appFetch } from '@main/infra/proxy'
import { getLatexWorkspacePreviewInfo } from '@shared/lib/latexWorkspacePreview'
import { hasReservedFileChar, sanitizeId } from '@shared/lib/sanitize'
import { LATEX_PREVIEW_RETENTION_DAYS, LATEX_PREVIEW_RETENTION_DEFAULT } from '@shared/lib/settingsMeta'
import {
  type LatexCompileResult,
  type LatexEngineStatus,
  type LatexImportEntry,
  type LatexImportResolution,
  type LatexImportResult,
  type LatexSynctexEditResult,
  type LatexWorkspaceEntry,
} from '@shared/types'
import { and, desc, eq, inArray } from 'drizzle-orm'
import { app, session, shell } from 'electron'
import log from 'electron-log/main'
import { access, constants, copy, createReadStream, createWriteStream, type Dirent, existsSync, lstatSync, mkdir, mkdirSync, mkdtemp, readdirSync, readFile, remove, rename, renameSync, rm, rmdirSync, rmSync, writeFile, writeFileSync } from 'fs-extra'

const latexLog = log.scope('latex')
const SOURCE_EXTENSIONS = new Set([
  'tex',
  'bib',
  'sty',
  'cls',
  'bst',
  'txt',
])
const MAX_COMPILE_LOG = 80_000
const activeCompiles = new Map<
  string,
  { child: ChildProcess, cancelled: boolean, done: Promise<void> }
>()
// 同工作区编译串行：检查与登记之间若有 await，两个调用会同时 spawn 并互相覆盖产物
const compileQueues = new Map<string, Promise<unknown>>()
// 最近一次成功编译使用跳图暂存的入口：键为 `paperId::workspaceRoot::entryFile`，值为该轮
// 编译的暂存根绝对路径，反查时据此剥掉 Input 记录里的镜像路径前缀
const stagedSynctexCompiles = new Map<string, string>()
/**
 * @description 同工作区编译串行队列。
 * @param key 论文与工作区键。
 * @param task 编译任务。
 * @returns 本轮编译结果。
 */
function queueCompile<T>(key: string, task: () => Promise<T>): Promise<T> {
  const previous = compileQueues.get(key) ?? Promise.resolve()
  const next = previous.catch(() => undefined).then(task)
  compileQueues.set(key, next)
  void next
    .catch(() => undefined)
    .finally(() => {
      if (compileQueues.get(key) === next)
        compileQueues.delete(key)
    })
  return next
}
let activeEngineInstall: AbortController | null = null

interface ReleaseAsset { name?: string, browser_download_url?: string }
interface GithubRelease { tag_name?: string, assets?: ReleaseAsset[] }

/**
 * @description 校验附件相对路径并返回规范化片段。
 * @param value 附件根或工作区内的相对路径。
 * @param allowEmpty 是否允许表示附件根目录的空路径。
 * @returns 由正斜杠分隔的安全路径片段。
 */
function pathParts(value: string, allowEmpty = false): string[] {
  if (!value && allowEmpty)
    return []
  const parts = value.split('/')
  if (
    !value
    || value.includes('\\')
    || parts.some(
      part =>
        !part
        || part === '.'
        || part === '..'
        || hasReservedFileChar(part),
    )
  ) {
    throw new Error('LaTeX 工作区路径无效')
  }
  return parts
}

/**
 * @description 解析工作区根目录并拒绝软链接目录。
 * @param core 存储上下文。
 * @param paperId 条目 id。
 * @param workspaceRoot 工作区相对附件目录的路径。
 * @returns 已存在的工作区绝对路径。
 */
export function workspaceDirectory(core: Core, paperId: string, workspaceRoot: string): string {
  const base = resolveFolder(core, paperId)
  let current = base
  for (const part of pathParts(workspaceRoot, true)) {
    current = join(current, part)
    const st = lstatSync(current)
    if (!st.isDirectory() || st.isSymbolicLink())
      throw new Error('LaTeX 工作区目录无效')
  }
  const rel = relative(base, current)
  if (rel.startsWith('..') || isAbsolute(rel))
    throw new Error('LaTeX 工作区路径越界')
  if (!existsSync(current))
    throw new Error('LaTeX 工作区不存在')
  const rootStat = lstatSync(current)
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink())
    throw new Error('LaTeX 工作区不存在或不是普通文件夹')
  return current
}

/**
 * @description 解析工作区内的普通文件并拒绝目录跳转或软链接。
 * @param root 工作区绝对路径。
 * @param fileName 工作区内的相对文件路径。
 * @returns 已存在的普通文件绝对路径。
 */
function workspaceFile(root: string, fileName: string): string {
  const parts = pathParts(fileName)
  let current = root
  for (const [index, part] of parts.entries()) {
    current = join(current, part)
    // 缺失路径统一给业务提示:直接 lstat 抛出的 ENOENT 会携带本机绝对路径
    let st
    try {
      st = lstatSync(current)
    }
    catch {
      throw new Error(index === parts.length - 1
        ? 'LaTeX 文件不存在'
        : '文件路径中的目录不存在')
    }
    if (st.isSymbolicLink())
      throw new Error('LaTeX 工作区不支持软链接文件')
    if (index < parts.length - 1 && !st.isDirectory())
      throw new Error('文件路径中的目录不存在')
    if (index === parts.length - 1 && !st.isFile())
      throw new Error('LaTeX 文件不存在')
  }
  const rel = relative(root, current)
  if (rel.startsWith('..') || isAbsolute(rel))
    throw new Error('LaTeX 文件路径越界')
  return current
}

/**
 * @description 判断文件是否命中内建源码与文本扩展名集合。
 * @param fileName 工作区相对文件路径。
 * @returns 命中集合时为真。
 */
function isSourceFile(fileName: string): boolean {
  return SOURCE_EXTENSIONS.has(extname(fileName).slice(1).toLowerCase())
}

/**
 * @description 临时预览文件目录：按条目、工作区和入口文件相对路径分层。
 * @param paperId 条目 id。
 * @param workspaceRoot 工作区相对附件目录的路径。
 * @param entryFile 工作区内的 `.tex` 文件。
 * @returns PDF 输出目录。
 */
function previewDirectory(paperId: string, workspaceRoot: string, entryFile: string): string {
  const safeId = sanitizeId(paperId, 'item')
  const workspaceParts = pathParts(workspaceRoot, true)
  const entryParts = pathParts(entryFile)
  return join(
    app.getPath('temp'),
    'PaperBrain',
    'latex-preview',
    safeId,
    ...workspaceParts,
    ...entryParts.slice(0, -1),
  )
}

/**
 * @description 编译入口对应的临时 PDF 路径。
 * @param paperId 条目 id。
 * @param workspaceRoot 工作区相对附件目录的路径。
 * @param entryFile 工作区内的 `.tex` 文件。
 * @returns 临时 PDF 绝对路径。
 */
function previewFile(paperId: string, workspaceRoot: string, entryFile: string): string {
  if (extname(entryFile).toLowerCase() !== '.tex')
    throw new Error('编译入口必须是 .tex 文件')
  return join(previewDirectory(paperId, workspaceRoot, entryFile), `${basename(entryFile, extname(entryFile))}.pdf`)
}

/**
 * @description 编译入口对应的临时 synctex.gz 路径。
 * @param paperId 条目 id。
 * @param workspaceRoot 工作区相对附件目录的路径。
 * @param entryFile 工作区内的 `.tex` 文件。
 * @returns 与预览 PDF 同目录同词干的 synctex 数据绝对路径。
 */
function previewSynctexPath(paperId: string, workspaceRoot: string, entryFile: string): string {
  const pdf = previewFile(paperId, workspaceRoot, entryFile)
  return join(dirname(pdf), `${basename(pdf, extname(pdf))}.synctex.gz`)
}

/**
 * @description 读取当前设备的 Tectonic 设置。
 * @param core 存储上下文。
 * @returns 引擎目录、宏包缓存目录与错误继续策略。
 */
function engineSettings(core: Core): {
  directory: string
  cacheDirectory: string
  continueOnError: boolean
} {
  const settings = getSettings(core) as Record<string, unknown>
  return {
    directory: typeof settings.latexEngineDir === 'string'
      ? settings.latexEngineDir.trim()
      : '',
    cacheDirectory: typeof settings.latexCacheDir === 'string'
      ? settings.latexCacheDir.trim()
      : '',
    continueOnError: settings.latexContinueOnError !== false,
  }
}

/**
 * @description Tectonic 可执行文件路径。
 * @param directory 用户选择的引擎目录。
 * @returns Windows x64 可执行文件绝对路径。
 */
function executablePath(directory: string): string {
  if (!directory || !isAbsolute(directory))
    throw new Error('请先选择 Tectonic 引擎目录')
  return join(resolve(directory), 'tectonic.exe')
}

/** 版本检查超时:正常 --version 亚秒返回,超时视为可执行文件损坏或被安全软件挂起。 */
const VERSION_TIMEOUT_MS = 15_000

/** 下载停滞超时:连续无字节进展达此时长视为连接半开(不设总时长上限,慢速大文件不误杀)。 */
const DOWNLOAD_STALL_MS = 60_000

/**
 * @description 运行 Tectonic 版本检查并收集标准输出。
 * @param executable Tectonic 可执行文件路径。
 * @returns 引擎版本文本。
 * @remarks 整体超时杀进程并 reject,避免损坏可执行文件让状态检查永久挂起。
 */
function readVersion(executable: string): Promise<string> {
  return new Promise((resolveVersion, reject) => {
    const child = spawn(executable, ['--version'], {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let output = ''
    let settled = false
    const timer = setTimeout(() => {
      if (settled)
        return
      settled = true
      child.kill()
      reject(new Error('Tectonic 版本检查超时（可执行文件可能已损坏或被安全软件拦截）'))
    }, VERSION_TIMEOUT_MS)
    child.stdout.on('data', (chunk: Buffer) => (output += chunk.toString()))
    child.stderr.on('data', (chunk: Buffer) => (output += chunk.toString()))
    child.once('error', (error) => {
      if (settled)
        return
      settled = true
      clearTimeout(timer)
      reject(error)
    })
    child.once('close', (code) => {
      if (settled)
        return
      settled = true
      clearTimeout(timer)
      if (code === 0)
        resolveVersion(output.trim())
      else reject(new Error(output.trim() || 'Tectonic 版本检查失败'))
    })
  })
}

/**
 * @description 查询引擎文件与版本。
 * @param core 存储上下文。
 * @returns 引擎、宏包缓存目录与可用版本。
 */
export async function getEngineStatus(core: Core): Promise<LatexEngineStatus> {
  const paths = engineSettings(core)
  const executable = paths.directory
    ? executablePath(paths.directory)
    : ''
  if (!executable || !existsSync(executable)) {
    return {
      installed: false,
      version: null,
      directory: paths.directory,
      cacheDirectory: paths.cacheDirectory,
    }
  }
  try {
    const version = await readVersion(executable)
    return {
      installed: true,
      version,
      directory: paths.directory,
      cacheDirectory: paths.cacheDirectory,
    }
  }
  catch (e) {
    latexLog.warn(`Tectonic 状态检查失败: ${String((e as Error)?.message ?? e)}`)
    return {
      installed: false,
      version: null,
      directory: paths.directory,
      cacheDirectory: paths.cacheDirectory,
    }
  }
}

/**
 * @description 从 Tectonic 官方 GitHub Release 下载 Windows x64 引擎并安装到用户选择的目录。
 * @param core 存储上下文。
 * @param emit 主进程事件发射器。
 * @returns 安装后的引擎版本；用户取消时标记 cancelled。
 * @remarks 只支持 Windows x64；TeX 宏包由 Tectonic 首次编译时按需缓存。
 */
export async function installEngine(
  core: Core,
  emit: Emitter,
): Promise<{ version: string, cancelled: boolean }> {
  if (process.platform !== 'win32' || process.arch !== 'x64') {
    throw new Error('LaTeX 编辑器目前只支持 Windows x64')
  }
  if (activeEngineInstall)
    throw new Error('Tectonic 安装正在进行中')
  const controller = new AbortController()
  activeEngineInstall = controller
  let tempRoot: string | null = null
  // 下载停滞看门狗:连续无字节进展视为连接半开,中止并按失败上报(区别于用户手动取消)
  let downloadStalled = false
  let stallTimer: NodeJS.Timeout | null = null
  const armStallTimer = (): void => {
    if (stallTimer)
      clearTimeout(stallTimer)
    stallTimer = setTimeout(() => {
      downloadStalled = true
      controller.abort()
    }, DOWNLOAD_STALL_MS)
  }
  try {
    emit('latex-engine-progress', { phase: 'start', received: 0, total: 0 })
    const { directory } = engineSettings(core)
    executablePath(directory)
    const targetDir = resolve(directory)
    mkdirSync(targetDir, { recursive: true })
    if (!lstatSync(targetDir).isDirectory())
      throw new Error('Tectonic 引擎位置必须是文件夹')
    await access(targetDir, constants.W_OK)
    const releaseResponse = await appFetch(
      'https://api.github.com/repos/tectonic-typesetting/tectonic/releases/latest',
      {
        headers: { 'Accept': 'application/vnd.github+json', 'User-Agent': 'PaperBrain' },
        signal: controller.signal,
      },
    )
    if (!releaseResponse.ok)
      throw new Error(`读取 Tectonic 版本失败（HTTP ${releaseResponse.status}）`)
    const release = (await releaseResponse.json()) as GithubRelease
    const tag = String(release.tag_name ?? '')
    const version = tag.startsWith('tectonic@')
      ? tag.slice('tectonic@'.length)
      : ''
    if (!/^\d+\.\d+\.\d+$/.test(version))
      throw new Error('Tectonic Release 版本格式无效')
    const assetName = `tectonic-${version}-x86_64-pc-windows-msvc.zip`
    const asset = release.assets?.find(item => item.name === assetName && item.browser_download_url)
    if (!asset?.browser_download_url)
      throw new Error(`Tectonic Release 缺少 Windows x64 文件：${assetName}`)

    const tempDir = await mkdtemp(join(app.getPath('temp'), 'paperbrain-tectonic-'))
    tempRoot = tempDir
    const archivePath = join(tempDir, assetName)
    const stagedPath = join(tempDir, 'tectonic.exe')
    const targetPath = executablePath(targetDir)
    const backupPath = join(targetDir, 'tectonic.exe.previous')
    const response = await appFetch(asset.browser_download_url, {
      headers: { 'User-Agent': 'PaperBrain' },
      signal: controller.signal,
    })
    if (!response.ok || !response.body)
      throw new Error(`下载 Tectonic 失败（HTTP ${response.status}）`)
    const total = Number(response.headers.get('content-length')) || 0
    let received = 0
    armStallTimer()
    const meter = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        received += chunk.length
        emit('latex-engine-progress', { phase: 'download', received, total })
        armStallTimer()
        callback(null, chunk)
      },
    })
    await pipeline(
      Readable.fromWeb(response.body as import('node:stream/web').ReadableStream<Uint8Array>),
      meter,
      createWriteStream(archivePath),
      { signal: controller.signal },
    )
    if (stallTimer)
      clearTimeout(stallTimer)
    stallTimer = null
    const bytes = await readFile(archivePath)
    const executable = extractExecutable(bytes)
    await writeFile(stagedPath, executable)
    const installedVersion = await readVersion(stagedPath)
    if (!installedVersion.includes(version))
      throw new Error(`下载的 Tectonic 版本不匹配：${installedVersion}`)
    if (controller.signal.aborted) {
      emit('latex-engine-progress', { phase: 'cancelled' })
      return { version: '', cancelled: true }
    }

    let hadPrevious = false
    if (existsSync(targetPath)) {
      if (existsSync(backupPath))
        rmSync(backupPath, { force: true })
      renameSync(targetPath, backupPath)
      hadPrevious = true
    }
    try {
      renameSync(stagedPath, targetPath)
    }
    catch (e) {
      if (hadPrevious)
        renameSync(backupPath, targetPath)
      throw e
    }
    if (hadPrevious)
      rmSync(backupPath, { force: true })
    emit('latex-engine-progress', { phase: 'done', received, total })
    latexLog.info(`Tectonic 安装完成: version=${version} directory=${targetDir}`)
    return { version: installedVersion, cancelled: false }
  }
  catch (e) {
    if (controller.signal.aborted && downloadStalled) {
      emit('latex-engine-progress', { phase: 'failed', error: '下载停滞，已中止安装' })
      latexLog.error('Tectonic 安装失败: 下载停滞超时')
      throw new Error('Tectonic 下载停滞（连续无进展超时），请检查网络后重试')
    }
    if (controller.signal.aborted) {
      emit('latex-engine-progress', { phase: 'cancelled' })
      return { version: '', cancelled: true }
    }
    emit('latex-engine-progress', {
      phase: 'failed',
      error: String((e as Error)?.message ?? e),
    })
    latexLog.error(`Tectonic 安装失败: ${String((e as Error)?.message ?? e)}`)
    throw e
  }
  finally {
    activeEngineInstall = null
    if (stallTimer)
      clearTimeout(stallTimer)
    if (tempRoot)
      await rm(tempRoot, { recursive: true, force: true })
  }
}

/**
 * @description 取消正在进行的 Tectonic 引擎安装。
 * @returns 是否有安装任务收到取消请求。
 */
export function cancelEngineInstall(): { ok: true, cancelled: boolean } {
  if (!activeEngineInstall)
    return { ok: true, cancelled: false }
  activeEngineInstall.abort()
  return { ok: true, cancelled: true }
}

/**
 * @description 从 Release ZIP 中取出唯一的 `tectonic.exe` 文件。
 * @param archive ZIP 文件字节。
 * @returns 可执行文件字节。
 * @remarks 只解析 ZIP 中央目录，不展开归档中的其他文件。
 */
function extractExecutable(archive: Buffer): Buffer {
  let eocd = -1
  const scanStart = Math.max(0, archive.length - 65_557)
  for (let offset = archive.length - 22; offset >= scanStart; offset--) {
    if (archive.readUInt32LE(offset) === 0x06054B50) {
      eocd = offset
      break
    }
  }
  if (eocd < 0)
    throw new Error('Tectonic 下载文件不是有效 ZIP')
  const entries = archive.readUInt16LE(eocd + 10)
  let offset = archive.readUInt32LE(eocd + 16)
  let result: Buffer | null = null
  for (let index = 0; index < entries; index++) {
    if (archive.readUInt32LE(offset) !== 0x02014B50)
      throw new Error('Tectonic ZIP 目录损坏')
    const method = archive.readUInt16LE(offset + 10)
    const compressedSize = archive.readUInt32LE(offset + 20)
    const uncompressedSize = archive.readUInt32LE(offset + 24)
    const nameLength = archive.readUInt16LE(offset + 28)
    const extraLength = archive.readUInt16LE(offset + 30)
    const commentLength = archive.readUInt16LE(offset + 32)
    const localOffset = archive.readUInt32LE(offset + 42)
    const name = archive.toString('utf8', offset + 46, offset + 46 + nameLength).replaceAll('\\', '/')
    if (name.split('/').at(-1) === 'tectonic.exe') {
      if (result)
        throw new Error('Tectonic ZIP 中包含多个可执行文件')
      if (archive.readUInt32LE(localOffset) !== 0x04034B50)
        throw new Error('Tectonic ZIP 文件头损坏')
      const localNameLength = archive.readUInt16LE(localOffset + 26)
      const localExtraLength = archive.readUInt16LE(localOffset + 28)
      const dataOffset = localOffset + 30 + localNameLength + localExtraLength
      const compressed = archive.subarray(dataOffset, dataOffset + compressedSize)
      if (compressed.length !== compressedSize)
        throw new Error('Tectonic ZIP 内容不完整')
      if (method === 0)
        result = Buffer.from(compressed)
      else if (method === 8)
        result = inflateRawSync(compressed)
      else throw new Error(`Tectonic ZIP 使用不支持的压缩方式：${method}`)
      if (result.length !== uncompressedSize)
        throw new Error('Tectonic 可执行文件大小不匹配')
    }
    offset += 46 + nameLength + extraLength + commentLength
  }
  if (!result)
    throw new Error('Tectonic ZIP 中找不到 tectonic.exe')
  return result
}

/**
 * @description 创建并登记自动命名的 LaTeX 项目。
 * @param core 存储上下文。
 * @param paperId 条目 id。
 * @returns 新项目目录与主文件附件路径。
 */
export function createProject(core: Core, paperId: string): { directory: string, fileName: string } {
  if (!getPaper(core.handle, paperId))
    throw new Error('论文不存在')
  const base = resolveFolder(core, paperId)
  mkdirSync(base, { recursive: true })
  let index = 1
  let directory = ''
  let projectPath = ''
  while (true) {
    directory = index === 1
      ? 'LaTex-Project'
      : `LaTex-Project-${index}`
    projectPath = join(base, directory)
    if (!existsSync(projectPath))
      break
    index++
  }
  mkdirSync(projectPath)
  const fileName = `${directory}/main.tex`
  const source = '\\documentclass{article}\n\\begin{document}\nHello, LaTeX!\n\\end{document}\n'
  const target = attachmentPath(core, paperId, fileName)
  try {
    writeFileSync(target, source, 'utf8')
    insertAttachment(core.handle, paperId, 'tex', fileName)
  }
  catch (e) {
    rmSync(projectPath, { recursive: true, force: true })
    throw e
  }
  return { directory, fileName }
}

/**
 * @description 校验 `.tex` 附件并解析它所属的工作区。
 * @param core 存储上下文。
 * @param paperId 条目 id。
 * @param fileName 附件根目录内的 `.tex` 相对路径。
 * @returns 工作区相对目录与入口文件名。
 * @remarks 绑定目录下的入口使用最近的绑定祖先目录，否则以直接父目录为工作区。
 */
export function resolveOpenedWorkspace(
  core: Core,
  paperId: string,
  fileName: string,
): { workspaceRoot: string, entryFile: string } {
  if (extname(fileName).toLowerCase() !== '.tex')
    throw new Error('只支持打开 .tex 附件')
  const parts = pathParts(fileName)
  const attachment = getAttachmentByItem(core.handle, paperId, fileName)
  if (!attachment || attachment.ext !== 'tex')
    throw new Error('LaTeX 附件不存在')
  const ancestors = parts.slice(0, -1).map((_, i) => parts.slice(0, i + 1).join('/'))
  const parent = ancestors.at(-1) ?? ''
  workspaceDirectory(core, paperId, parent)
  const absoluteFile = attachmentPath(core, paperId, fileName)
  const st = lstatSync(absoluteFile)
  if (!st.isFile() || st.isSymbolicLink())
    throw new Error('LaTeX 附件不是普通文件')
  const binding = ancestors.length
    ? core.localHandle.db.select({ workspaceRoot: latexOverleafBindings.workspaceRoot })
        .from(latexOverleafBindings)
        .where(and(eq(latexOverleafBindings.paperId, paperId), inArray(latexOverleafBindings.workspaceRoot, ancestors)))
        .orderBy(desc(latexOverleafBindings.workspaceRoot))
        .get()
    : undefined
  const workspaceRoot = binding?.workspaceRoot ?? parent
  const entryFile = workspaceRoot
    ? fileName.slice(workspaceRoot.length + 1)
    : fileName
  return { workspaceRoot, entryFile }
}

/**
 * @description 列出工作区文件树，跳过隐藏项与软链接。
 * @param core 存储上下文。
 * @param paperId 条目 id。
 * @param workspaceRoot 工作区相对附件目录的路径。
 * @returns 按目录优先排序的相对路径清单。
 */
export function listWorkspaceFiles(core: Core, paperId: string, workspaceRoot: string): LatexWorkspaceEntry[] {
  const root = workspaceDirectory(core, paperId, workspaceRoot)
  const entries: LatexWorkspaceEntry[] = []
  const visit = (folder: string, prefix: string): void => {
    let children: Dirent[]
    try {
      children = readdirSync(folder, { withFileTypes: true })
    }
    catch (e) {
      latexLog.warn(`LaTeX 文件夹读取失败: ${folder}: ${String((e as Error)?.message ?? e)}`)
      return
    }
    children.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN', { numeric: true, sensitivity: 'base' }))
    for (const child of children) {
      if (child.name.startsWith('.') || child.isSymbolicLink())
        continue
      const path = prefix
        ? `${prefix}/${child.name}`
        : child.name
      if (child.isDirectory()) {
        entries.push({
          path,
          name: child.name,
          directory: true,
          editable: false,
        })
        visit(join(folder, child.name), path)
      }
      else if (child.isFile()) {
        entries.push({
          path,
          name: child.name,
          directory: false,
          editable: isSourceFile(path) || !getLatexWorkspacePreviewInfo(path),
        })
      }
    }
  }
  visit(root, '')
  return entries
}

/**
 * @description 解析工作区内的条目路径并校验包含性与软链接。
 * @param root 工作区绝对根目录。
 * @param entryPath 工作区相对路径。
 * @param allowMissing 是否允许最后一级不存在。
 * @returns 条目绝对路径。
 */
function workspaceEntryPath(root: string, entryPath: string, allowMissing = false): string {
  const parts = pathParts(entryPath)
  let current = root
  for (const [index, part] of parts.entries()) {
    current = join(current, part)
    let stat
    try {
      stat = lstatSync(current)
    }
    catch (e) {
      if (allowMissing && index === parts.length - 1 && (e as NodeJS.ErrnoException).code === 'ENOENT') {
        return current
      }
      throw e
    }
    if (stat.isSymbolicLink())
      throw new Error('LaTeX 工作区不支持软链接')
    if (index < parts.length - 1 && !stat.isDirectory())
      throw new Error('文件路径中的目录不存在')
    if (index === parts.length - 1 && !stat.isDirectory() && !stat.isFile()) {
      throw new Error('LaTeX 工作区条目类型无效')
    }
  }
  const rel = relative(root, current)
  if (!rel || rel.startsWith('..') || isAbsolute(rel))
    throw new Error('LaTeX 文件路径越界')
  return current
}

/**
 * @description 解析工作区目录路径。
 * @param root 工作区绝对根目录。
 * @param directoryPath 工作区相对目录；空串表示根目录。
 * @returns 目录绝对路径。
 */
function workspaceDirectoryPath(root: string, directoryPath: string): string {
  if (!directoryPath)
    return root
  const path = workspaceEntryPath(root, directoryPath)
  if (!lstatSync(path).isDirectory())
    throw new Error('目标不是文件夹')
  return path
}

/**
 * @description 组合工作区条目在附件根下的相对路径。
 * @param workspaceRoot 工作区相对目录。
 * @param entryPath 工作区内条目路径。
 * @returns 附件登记名。
 */
function workspaceAttachmentName(workspaceRoot: string, entryPath: string): string {
  return workspaceRoot
    ? `${workspaceRoot}/${entryPath}`
    : entryPath
}

/**
 * @description 判断工作区条目是否存在（不跟随软链接）。
 * @param path 条目绝对路径。
 * @returns 存在时为 true。
 */
function entryExists(path: string): boolean {
  try {
    lstatSync(path)
    return true
  }
  catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT')
      return false
    throw e
  }
}

/**
 * @description 工作区文件系统条目类型。
 */
type WorkspaceEntryKind = 'file' | 'directory'

/**
 * @description 检查工作区目标路径及其父级条目类型。
 * @param root 工作区绝对路径。
 * @param entryPath 工作区内的相对路径。
 * @returns 目标类型；父路径为文件时同时返回阻塞路径。
 * @remarks 路径任一段为软链接或特殊文件时抛错。
 */
function inspectWorkspaceEntry(
  root: string,
  entryPath: string,
): { kind: WorkspaceEntryKind | null, blockingPath?: string } {
  const parts = pathParts(entryPath)
  let current = root
  const currentParts: string[] = []
  for (const [index, part] of parts.entries()) {
    current = join(current, part)
    currentParts.push(part)
    let stat
    try {
      stat = lstatSync(current)
    }
    catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT')
        return { kind: null }
      throw e
    }
    if (stat.isSymbolicLink())
      throw new Error('LaTeX 工作区不支持软链接')
    const kind = stat.isDirectory()
      ? 'directory'
      : stat.isFile()
        ? 'file'
        : null
    if (!kind)
      throw new Error('LaTeX 工作区条目类型无效')
    if (index < parts.length - 1 && kind === 'file') {
      return {
        kind,
        blockingPath: currentParts.join('/'),
      }
    }
    if (index === parts.length - 1)
      return { kind }
  }
  return { kind: null }
}

/**
 * @description 校验条目名不含路径段且不以点开头。
 * @param name 用户输入名称。
 * @throws 名称非法时抛错。
 */
function safeEntryName(name: string): void {
  if (name.startsWith('.'))
    throw new Error('文件名不能以点开头')
  if (pathParts(name).length !== 1)
    throw new Error('文件名无效')
}

/**
 * @description 查询 LaTeX 工作区中的条目类型和附件相对路径。
 * @param core 存储上下文。
 * @param paperId 条目 id。
 * @param workspaceRoot 工作区相对附件目录的路径。
 * @param entryPath 工作区内的文件或文件夹相对路径。
 * @returns 条目路径、附件相对路径与目录标记。
 */
export function getWorkspaceEntryInfo(
  core: Core,
  paperId: string,
  workspaceRoot: string,
  entryPath: string,
): { path: string, fileName: string, directory: boolean } {
  const root = workspaceDirectory(core, paperId, workspaceRoot)
  const path = workspaceEntryPath(root, entryPath)
  const directory = lstatSync(path).isDirectory()
  return {
    path: entryPath,
    fileName: workspaceAttachmentName(workspaceRoot, entryPath),
    directory,
  }
}

/**
 * @description 在系统资源管理器中定位工作区条目或打开所在目录。
 * @param core 存储上下文。
 * @param paperId 条目 id。
 * @param workspaceRoot 工作区相对附件目录的路径。
 * @param entryPath 工作区内的条目相对路径；文件定位所在文件夹并选中，文件夹直接打开，空串表示打开工作区根目录。
 * @returns 成功结果；路径无效或目录无法打开时返回 error。
 */
export async function revealWorkspaceEntry(
  core: Core,
  paperId: string,
  workspaceRoot: string,
  entryPath: string,
): Promise<{ ok: true } | { error: string }> {
  let root: string
  let path = ''
  try {
    root = workspaceDirectory(core, paperId, workspaceRoot)
    if (entryPath)
      path = workspaceEntryPath(root, entryPath)
  }
  catch (e) {
    return {
      error: String((e as Error)?.message ?? e),
    }
  }
  if (!path || lstatSync(path).isDirectory()) {
    const error = await shell.openPath(path || root)
    if (error)
      return { error }
    return { ok: true }
  }
  shell.showItemInFolder(path)
  return { ok: true }
}

/**
 * @description 在 LaTeX 工作区中新建空文件或文件夹。
 * @param core 存储上下文。
 * @param paperId 条目 id。
 * @param workspaceRoot 工作区相对附件目录的路径。
 * @param targetDirectory 新条目所在的工作区相对目录，空串表示工作区根目录。
 * @param name 单个文件或文件夹名称。
 * @param directory 是否创建文件夹。
 * @returns 新条目的工作区相对路径。
 */
export async function createWorkspaceEntry(
  core: Core,
  paperId: string,
  workspaceRoot: string,
  targetDirectory: string,
  name: string,
  directory: boolean,
): Promise<{ path: string }> {
  safeEntryName(name)
  const root = workspaceDirectory(core, paperId, workspaceRoot)
  const parent = workspaceDirectoryPath(root, targetDirectory)
  const absolutePath = join(parent, name)
  const entryPath = targetDirectory
    ? `${targetDirectory}/${name}`
    : name
  const fileName = workspaceAttachmentName(workspaceRoot, entryPath)
  if (entryExists(absolutePath) || getAttachmentByItem(core.handle, paperId, fileName)) {
    throw new Error('已存在同名文件或文件夹')
  }
  if (directory) {
    await mkdir(absolutePath)
  }
  else {
    await writeFile(absolutePath, '', { flag: 'wx' })
    try {
      insertAttachment(core.handle, paperId, extname(name).slice(1).toLowerCase(), fileName, {
        isMain: false,
      })
    }
    catch (e) {
      await remove(absolutePath)
      throw e
    }
  }
  return { path: entryPath }
}

/**
 * @description 重命名尚未登记为附件的普通工作区文件。
 * @param core 存储上下文。
 * @param paperId 条目 id。
 * @param workspaceRoot 工作区相对附件目录的路径。
 * @param entryPath 工作区内的文件相对路径。
 * @param newName 新文件名。
 * @returns 新文件的工作区相对路径。
 */
export async function renameUnregisteredWorkspaceFile(
  core: Core,
  paperId: string,
  workspaceRoot: string,
  entryPath: string,
  newName: string,
): Promise<{ path: string }> {
  safeEntryName(newName)
  const root = workspaceDirectory(core, paperId, workspaceRoot)
  const source = workspaceEntryPath(root, entryPath)
  if (lstatSync(source).isDirectory())
    throw new Error('该操作只适用于文件')
  const oldAttachmentName = workspaceAttachmentName(workspaceRoot, entryPath)
  if (getAttachmentByItem(core.handle, paperId, oldAttachmentName)) {
    throw new Error('附件状态已变化，请刷新文件树后重试')
  }
  const parentPath = entryPath.includes('/')
    ? entryPath.slice(0, entryPath.lastIndexOf('/'))
    : ''
  const newPath = parentPath
    ? `${parentPath}/${newName}`
    : newName
  const destination = workspaceEntryPath(root, newPath, true)
  const newAttachmentName = workspaceAttachmentName(workspaceRoot, newPath)
  if (entryExists(destination) || getAttachmentByItem(core.handle, paperId, newAttachmentName)) {
    throw new Error('已存在同名文件')
  }
  await rename(source, destination)
  try {
    insertAttachment(
      core.handle,
      paperId,
      extname(newName).slice(1).toLowerCase(),
      newAttachmentName,
      { isMain: false },
    )
  }
  catch (e) {
    try {
      await rename(destination, source)
    }
    catch (rollbackError) {
      latexLog.error(
        `未登记附件改名后登记失败且回滚失败: ${oldAttachmentName} -> ${newAttachmentName}: ${String((rollbackError as Error)?.message ?? rollbackError)}`,
      )
    }
    throw e
  }
  return { path: newPath }
}

/**
 * @description 将尚未登记为附件的普通工作区文件移动到指定目录并建立附件记录。
 * @param core 存储上下文。
 * @param paperId 条目 id。
 * @param workspaceRoot 工作区相对附件目录的路径。
 * @param entryPath 工作区内的源文件相对路径。
 * @param targetDirectory 目标工作区目录，空串表示工作区根目录。
 * @returns 新文件的工作区相对路径。
 */
export async function moveUnregisteredWorkspaceFile(
  core: Core,
  paperId: string,
  workspaceRoot: string,
  entryPath: string,
  targetDirectory: string,
): Promise<{ path: string }> {
  const root = workspaceDirectory(core, paperId, workspaceRoot)
  const source = workspaceEntryPath(root, entryPath)
  if (!lstatSync(source).isFile())
    throw new Error('该操作只适用于普通文件')
  const oldAttachmentName = workspaceAttachmentName(workspaceRoot, entryPath)
  if (getAttachmentByItem(core.handle, paperId, oldAttachmentName)) {
    throw new Error('附件状态已变化，请刷新文件树后重试')
  }
  const name = basename(entryPath)
  const newPath = targetDirectory
    ? `${targetDirectory}/${name}`
    : name
  if (newPath === entryPath)
    return { path: entryPath }
  const destination = workspaceEntryPath(root, newPath, true)
  const newAttachmentName = workspaceAttachmentName(workspaceRoot, newPath)
  if (entryExists(destination) || getAttachmentByItem(core.handle, paperId, newAttachmentName)) {
    throw new Error('目标位置已存在同名条目')
  }
  await rename(source, destination)
  try {
    insertAttachment(
      core.handle,
      paperId,
      extname(name).slice(1).toLowerCase(),
      newAttachmentName,
      { isMain: false },
    )
  }
  catch (e) {
    try {
      await rename(destination, source)
    }
    catch (rollbackError) {
      latexLog.error(
        `未登记附件移动后登记失败且回滚失败: ${oldAttachmentName} -> ${newAttachmentName}: ${String((rollbackError as Error)?.message ?? rollbackError)}`,
      )
    }
    throw e
  }
  return { path: newPath }
}

/**
 * @description 校验系统拖入的源文件路径并返回文件大小。
 * @param sourcePath 本机绝对路径。
 * @returns 规范化路径与普通文件大小。
 * @remarks 路径任一片段为软链接或目标不是普通文件时抛错。
 */
function externalFileStat(sourcePath: string): { path: string, size: number } {
  if (!isAbsolute(sourcePath))
    throw new Error('源文件路径必须是绝对路径')
  const absolutePath = resolve(sourcePath)
  const root = parse(absolutePath).root
  let current = root
  const parts = absolutePath.slice(root.length).split(sep).filter(Boolean)
  for (const [index, part] of parts.entries()) {
    current = join(current, part)
    const stat = lstatSync(current)
    if (stat.isSymbolicLink())
      throw new Error('不支持导入软链接')
    if (index < parts.length - 1 && !stat.isDirectory())
      throw new Error('源文件路径中的目录无效')
    if (index === parts.length - 1 && !stat.isFile())
      throw new Error('只支持导入普通文件')
    if (index === parts.length - 1)
      return { path: absolutePath, size: stat.size }
  }
  throw new Error('源文件路径无效')
}

/**
 * @description 为同批拖入的重名顶层项生成不冲突名称。
 * @param name 原始顶层名称。
 * @param directory 顶层条目是否为目录。
 * @param index 当前候选序号。
 * @returns 带有可选序号后缀的名称。
 */
function externalImportName(name: string, directory: boolean, index: number): string {
  if (index === 0)
    return name
  const extension = directory
    ? ''
    : extname(name)
  const stem = extension
    ? name.slice(0, -extension.length)
    : name
  return `${stem} (${index})${extension}`
}

/**
 * @description 将系统拖入的文件和目录导入 LaTeX 工作区并登记文件附件。
 * @param core 存储上下文。
 * @param paperId 条目 id。
 * @param workspaceRoot 工作区相对附件目录的路径。
 * @param targetDirectory 目标工作区目录，空串表示工作区根目录。
 * @param inputEntries 拖入的文件和目录清单。
 * @param emit 主进程事件发射器。
 * @param resolution 已确认时应用于本次全部同路径文件冲突的处理方式。
 * @returns 导入结果；首次发现文件冲突时只返回清单，不写入文件。
 * @remarks 导入内容不限制扩展名；隐藏路径、软链接与特殊文件不会导入。
 */
export async function importWorkspaceEntries(
  core: Core,
  paperId: string,
  workspaceRoot: string,
  targetDirectory: string,
  inputEntries: LatexImportEntry[],
  emit: Emitter,
  resolution?: LatexImportResolution,
): Promise<LatexImportResult> {
  const root = workspaceDirectory(core, paperId, workspaceRoot)
  const target = workspaceDirectoryPath(root, targetDirectory)
  const skipped: Array<{ path: string, reason: string }> = []
  const entries: Array<LatexImportEntry & { parts: string[] }> = []
  const seenEntries = new Set<string>()

  for (const entry of inputEntries) {
    const label = String(entry?.relativePath ?? '')
    try {
      if (!Number.isInteger(entry.rootIndex) || entry.rootIndex < 0)
        throw new Error('拖入条目标识无效')
      if (entry.kind !== 'file' && entry.kind !== 'directory')
        throw new Error('条目类型无效')
      const parts = pathParts(label)
      if (parts.some(part => part.startsWith('.'))) {
        skipped.push({ path: label, reason: '隐藏路径不导入' })
        continue
      }
      for (const part of parts) safeEntryName(part)
      const key = `${entry.rootIndex}\0${label}`
      if (seenEntries.has(key))
        continue
      seenEntries.add(key)
      if (entry.kind === 'file' && typeof entry.sourcePath !== 'string') {
        throw new Error('无法读取拖入文件的本机路径')
      }
      entries.push({ ...entry, relativePath: label, parts })
    }
    catch (e) {
      skipped.push({
        path: label,
        reason: String((e as Error)?.message ?? e),
      })
    }
  }

  const roots = new Map<number, { name: string, directory: boolean }>()
  const acceptedEntries: typeof entries = []
  for (const entry of entries) {
    const name = entry.parts[0]
    const topLevel = entry.parts.length === 1
    const existing = roots.get(entry.rootIndex)
    if (existing && existing.name !== name) {
      skipped.push({ path: entry.relativePath, reason: '同一拖入项目包含多个顶层名称' })
      continue
    }
    if (existing && !existing.directory && !topLevel) {
      skipped.push({ path: entry.relativePath, reason: '文件不能包含子路径' })
      continue
    }
    if (topLevel) {
      if (existing && existing.directory !== (entry.kind === 'directory')) {
        skipped.push({ path: entry.relativePath, reason: '顶层条目类型冲突' })
        continue
      }
      roots.set(entry.rootIndex, { name, directory: entry.kind === 'directory' })
    }
    else if (!existing) {
      roots.set(entry.rootIndex, { name, directory: true })
    }
    acceptedEntries.push(entry)
  }

  const registeredRows = listAttachmentRows(core.handle, paperId) as Array<{ fileName: string }>
  const pathKey = (value: string) =>
    process.platform === 'win32'
      ? value.toLowerCase()
      : value
  const registered = new Set(registeredRows.map(row => pathKey(row.fileName)))
  const isRegisteredFile = (fileName: string) => registered.has(pathKey(fileName))
  const hasRegisteredChildren = (directoryName: string) => {
    const prefix = `${pathKey(directoryName)}/`
    return [...registered].some(name => name.startsWith(prefix))
  }
  const reservedRootNames = new Set<string>()
  const renamedRoots = new Map<number, string>()
  for (const [rootIndex, item] of roots) {
    let candidate = item.name
    for (let suffix = 0; ; suffix++) {
      candidate = externalImportName(item.name, item.directory, suffix)
      const reservationKey = pathKey(candidate)
      if (!reservedRootNames.has(reservationKey)) {
        reservedRootNames.add(reservationKey)
        break
      }
    }
    renamedRoots.set(rootIndex, candidate)
  }

  const mappedEntries = acceptedEntries
    .filter(entry => renamedRoots.has(entry.rootIndex))
    .map((entry) => {
      const parts = [...entry.parts]
      parts[0] = renamedRoots.get(entry.rootIndex)!
      const destinationPath = parts.join('/')
      const workspacePath = targetDirectory
        ? `${targetDirectory}/${destinationPath}`
        : destinationPath
      return { ...entry, destinationPath, workspacePath }
    })
  const typeByPath = new Map<string, 'file' | 'directory'>()
  const uniqueEntries = mappedEntries.filter((entry) => {
    const key = pathKey(entry.workspacePath)
    const prior = typeByPath.get(key)
    if (prior) {
      skipped.push({ path: entry.relativePath, reason: '拖入项目包含重复路径' })
      return false
    }
    typeByPath.set(key, entry.kind)
    return true
  })

  const conflicts = new Set<string>()
  const blockedDirectories = new Set<string>()
  const skippedPaths = new Set<string>()
  const preflightEntries = [...uniqueEntries].sort(
    (a, b) =>
      a.parts.length - b.parts.length
      || Number(a.kind !== 'directory') - Number(b.kind !== 'directory'),
  )
  for (const entry of preflightEntries) {
    const blockedBy = [...blockedDirectories].find(
      path => entry.workspacePath === path || entry.workspacePath.startsWith(`${path}/`),
    )
    if (blockedBy) {
      skipped.push({ path: entry.relativePath, reason: '上级路径与目标条目类型不一致' })
      skippedPaths.add(entry.workspacePath)
      continue
    }

    const inspection = inspectWorkspaceEntry(root, entry.workspacePath)
    if (inspection.blockingPath) {
      blockedDirectories.add(inspection.blockingPath)
      skippedPaths.add(entry.workspacePath)
      skipped.push({ path: entry.relativePath, reason: '目标路径中的父级是文件' })
      continue
    }

    const fullName = workspaceAttachmentName(workspaceRoot, entry.workspacePath)
    const registeredFile = isRegisteredFile(fullName)
    const registeredDirectory = hasRegisteredChildren(fullName)
    const diskKind = inspection.kind
    const inconsistentRecords
      = (diskKind === 'directory' && registeredFile)
        || (diskKind === 'file' && registeredDirectory)
        || (diskKind === null && registeredFile && registeredDirectory)
    if (inconsistentRecords) {
      if (entry.kind === 'directory')
        blockedDirectories.add(entry.workspacePath)
      skippedPaths.add(entry.workspacePath)
      skipped.push({ path: entry.relativePath, reason: '目标文件与附件记录类型不一致' })
      continue
    }

    const existingKind
      = diskKind ?? (registeredFile
        ? 'file'
        : registeredDirectory ? 'directory' : null)
    if (existingKind === entry.kind && entry.kind === 'file') {
      conflicts.add(entry.workspacePath)
    }
    else if (existingKind && existingKind !== entry.kind) {
      if (entry.kind === 'directory')
        blockedDirectories.add(entry.workspacePath)
      skippedPaths.add(entry.workspacePath)
      skipped.push({ path: entry.relativePath, reason: '目标位置已存在不同类型的条目' })
    }
  }

  const conflictPaths = [...conflicts]
  if (conflictPaths.length > 0 && !resolution) {
    return {
      imported: [],
      skipped,
      conflicts: conflictPaths,
      requiresResolution: true,
    }
  }

  const imported: string[] = []
  const importableEntries = preflightEntries.filter(
    entry => !skippedPaths.has(entry.workspacePath),
  )
  const directories = importableEntries.filter(entry => entry.kind === 'directory')
  for (const entry of directories) {
    const destination = join(target, ...entry.destinationPath.split('/'))
    try {
      mkdirSync(destination, { recursive: true })
      imported.push(entry.workspacePath)
    }
    catch (e) {
      skipped.push({
        path: entry.relativePath,
        reason: String((e as Error)?.message ?? e),
      })
    }
  }

  const files = importableEntries.filter(entry => entry.kind === 'file')
  for (const entry of files) {
    const taskId = randomUUID()
    const fileName = entry.workspacePath
    const fullName = workspaceAttachmentName(workspaceRoot, fileName)
    const destination = join(target, ...entry.destinationPath.split('/'))
    const isConflict = conflicts.has(fileName)
    if (isConflict && resolution === 'skip') {
      skipped.push({ path: entry.relativePath, reason: '同名文件已跳过' })
      continue
    }

    const registeredBefore = isRegisteredFile(fullName)
    let temporaryDirectory = ''
    let backupPath = ''
    let destinationCreated = false
    let destinationReplaced = false
    let destinationBackedUp = false
    let preserveTemporaryDirectory = false
    try {
      const sourceInfo = externalFileStat(String(entry.sourcePath ?? ''))
      mkdirSync(dirname(destination), { recursive: true })
      let outputPath = destination
      if (isConflict) {
        temporaryDirectory = await mkdtemp(join(dirname(destination), '.paperbrain-import-'))
        outputPath = join(temporaryDirectory, basename(destination))
        if (entryExists(destination)) {
          backupPath = join(temporaryDirectory, 'original')
        }
      }
      let received = 0
      let lastReported = performance.now()
      emit('attach-copy-progress', {
        itemId: paperId,
        taskId,
        fileName: fullName,
        received,
        total: sourceInfo.size,
      })
      const meter = new Transform({
        transform(chunk: Buffer, _encoding, callback) {
          received += chunk.length
          const now = performance.now()
          if (now - lastReported >= 200 || received === sourceInfo.size) {
            lastReported = now
            emit('attach-copy-progress', {
              itemId: paperId,
              taskId,
              fileName: fullName,
              received,
              total: sourceInfo.size,
            })
          }
          callback(null, chunk)
        },
      })
      const writeStream = createWriteStream(outputPath, { flags: 'wx' })
      if (!temporaryDirectory)
        writeStream.once('open', () => { destinationCreated = true })
      await pipeline(createReadStream(sourceInfo.path), meter, writeStream)
      if (temporaryDirectory) {
        if (backupPath) {
          await rename(destination, backupPath)
          destinationBackedUp = true
        }
        await rename(outputPath, destination)
        destinationReplaced = true
      }
      if (!registeredBefore) {
        insertAttachment(
          core.handle,
          paperId,
          extname(fullName).slice(1).toLowerCase(),
          fullName,
          { isMain: false },
        )
        registered.add(pathKey(fullName))
      }
      imported.push(fileName)
      emit('attach-copy-done', {
        itemId: paperId,
        taskId,
        fileName: fullName,
        size: sourceInfo.size,
      })
    }
    catch (e) {
      if (destinationReplaced) {
        const restore = backupPath && destinationBackedUp
          ? remove(destination).then(() => rename(backupPath, destination))
          : remove(destination)
        await restore.catch((restoreError: unknown) => {
          preserveTemporaryDirectory = Boolean(backupPath && destinationBackedUp)
          latexLog.error(`LaTeX 覆盖失败后恢复目标文件失败: ${destination}: ${String((restoreError as Error)?.message ?? restoreError)}`)
        })
      }
      else if (destinationBackedUp) {
        await rename(backupPath, destination).catch((restoreError: unknown) => {
          preserveTemporaryDirectory = true
          latexLog.error(`LaTeX 覆盖失败后恢复目标文件失败: ${destination}: ${String((restoreError as Error)?.message ?? restoreError)}`)
        })
      }
      else if (destinationCreated) {
        await remove(destination).catch((cleanupError: unknown) => {
          latexLog.error(`LaTeX 拖入文件清理失败: ${destination}: ${String((cleanupError as Error)?.message ?? cleanupError)}`)
        })
      }
      const reason = String((e as Error)?.message ?? e)
      skipped.push({ path: entry.relativePath, reason })
      emit('attach-copy-failed', {
        itemId: paperId,
        taskId,
        fileName: fullName,
        error: reason,
      })
    }
    finally {
      if (temporaryDirectory && !preserveTemporaryDirectory) {
        await remove(temporaryDirectory).catch((cleanupError: unknown) => {
          latexLog.error(`LaTeX 导入临时文件清理失败: ${temporaryDirectory}: ${String((cleanupError as Error)?.message ?? cleanupError)}`)
        })
      }
    }
  }

  return {
    imported,
    skipped,
    conflicts: conflictPaths,
    requiresResolution: false,
  }
}

/**
 * @description 收集目录内可复制的普通文件相对路径。
 * @param source 源文件或目录。
 * @param prefix 当前递归前缀。
 * @returns 相对路径清单。
 */
function collectCopyFiles(source: string, prefix = ''): string[] {
  const stat = lstatSync(source)
  if (stat.isSymbolicLink())
    throw new Error('文件夹中包含软链接，无法复制')
  if (stat.isFile())
    return [prefix]
  if (!stat.isDirectory())
    throw new Error('文件夹中包含不支持的文件类型')
  const files: string[] = []
  for (const child of readdirSync(source, { withFileTypes: true })) {
    const childPath = join(source, child.name)
    if (child.isSymbolicLink())
      throw new Error('文件夹中包含软链接，无法复制')
    const childPrefix = prefix
      ? `${prefix}/${child.name}`
      : child.name
    if (child.isDirectory())
      files.push(...collectCopyFiles(childPath, childPrefix))
    else if (child.isFile())
      files.push(childPrefix)
    else throw new Error('文件夹中包含不支持的文件类型')
  }
  return files
}

/**
 * @description 生成不冲突的副本名称。
 * @param name 原条目名。
 * @param directory 是否为目录。
 * @param index 递增序号。
 * @returns 带 copy 后缀的名称。
 */
function copyName(name: string, directory: boolean, index: number): string {
  const suffix = index === 1
    ? ' (copy)'
    : ` (copy ${index})`
  if (directory)
    return `${name}${suffix}`
  const extension = extname(name)
  return `${basename(name, extension)}${suffix}${extension}`
}

/**
 * @description 将工作区中的单个文件或文件夹复制到指定目录，并登记复制出的附件。
 * @param core 存储上下文。
 * @param paperId 条目 id。
 * @param workspaceRoot 工作区相对附件目录的路径。
 * @param sourcePath 工作区内的源文件或文件夹相对路径。
 * @param targetDirectory 粘贴目标目录，空串表示工作区根目录。
 * @returns 新复制条目的工作区相对路径。
 * @remarks 复制会递归包含普通文件；软链接与特殊文件会导致操作失败。
 */
export async function copyWorkspaceEntry(
  core: Core,
  paperId: string,
  workspaceRoot: string,
  sourcePath: string,
  targetDirectory: string,
): Promise<{ path: string }> {
  const root = workspaceDirectory(core, paperId, workspaceRoot)
  const source = workspaceEntryPath(root, sourcePath)
  const sourceStat = lstatSync(source)
  const directory = sourceStat.isDirectory()
  const target = workspaceDirectoryPath(root, targetDirectory)
  const targetRelative = relative(source, target)
  if (
    directory
    && (targetRelative === '' || (!targetRelative.startsWith(`..${sep}`) && targetRelative !== '..' && !isAbsolute(targetRelative)))
  ) {
    throw new Error('文件夹不能复制到自身或其子文件夹')
  }
  const sourceName = sourcePath.slice(sourcePath.lastIndexOf('/') + 1)
  const sourceFiles = collectCopyFiles(source)
  const rows = listAttachmentRows(core.handle, paperId) as Array<{ fileName: string }>
  const registered = new Set(rows.map(row => row.fileName))
  let copyPath = ''
  let destination = ''
  for (let index = 1; ; index++) {
    const candidate = copyName(sourceName, directory, index)
    copyPath = targetDirectory
      ? `${targetDirectory}/${candidate}`
      : candidate
    const fullName = workspaceAttachmentName(workspaceRoot, copyPath)
    const fullPrefix = `${fullName}/`
    const hasRegisteredDescendant = [...registered].some(name => name.startsWith(fullPrefix))
    destination = join(target, candidate)
    if (!entryExists(destination) && !registered.has(fullName) && !hasRegisteredDescendant)
      break
  }
  await copy(source, destination, { overwrite: false, errorOnExist: true, dereference: false })
  const createdIds: string[] = []
  try {
    for (const relativeFile of sourceFiles) {
      const visiblePath = directory
        ? `${copyPath}/${relativeFile}`
        : copyPath
      if (visiblePath.split('/').some(part => part.startsWith('.')))
        continue
      const fileName = workspaceAttachmentName(workspaceRoot, visiblePath)
      const result = insertAttachment(
        core.handle,
        paperId,
        extname(fileName).slice(1).toLowerCase(),
        fileName,
        { isMain: false },
      ) as { id?: unknown }
      if (typeof result.id === 'string')
        createdIds.push(result.id)
    }
  }
  catch (e) {
    for (const id of createdIds) deleteAttachmentRow(core.handle, id)
    await remove(destination)
    throw e
  }
  return { path: copyPath }
}

/**
 * @description 永久删除未登记为附件的工作区文件。
 * @param core 存储上下文。
 * @param paperId 条目 id。
 * @param workspaceRoot 工作区相对附件目录的路径。
 * @param entryPath 工作区内的文件相对路径。
 */
export async function deleteUnregisteredWorkspaceFile(
  core: Core,
  paperId: string,
  workspaceRoot: string,
  entryPath: string,
): Promise<void> {
  const root = workspaceDirectory(core, paperId, workspaceRoot)
  const path = workspaceEntryPath(root, entryPath)
  if (lstatSync(path).isDirectory())
    throw new Error('该操作只适用于文件')
  const fileName = workspaceAttachmentName(workspaceRoot, entryPath)
  if (getAttachmentByItem(core.handle, paperId, fileName)) {
    throw new Error('附件状态已变化，请刷新文件树后重试')
  }
  await remove(path)
}

/**
 * @description 读取工作区中的文本文件。
 * @param core 存储上下文。
 * @param paperId 条目 id。
 * @param workspaceRoot 工作区相对附件目录的路径。
 * @param fileName 工作区内的文本相对路径。
 * @returns UTF-8 文件内容。
 */
export async function readSource(core: Core, paperId: string, workspaceRoot: string, fileName: string): Promise<string> {
  if (!isSourceFile(fileName) && getLatexWorkspacePreviewInfo(fileName))
    throw new Error('该文件类型使用资源预览打开')
  const bytes = await readFile(workspaceFile(workspaceDirectory(core, paperId, workspaceRoot), fileName))
  if (isSourceFile(fileName))
    return bytes.toString('utf8')

  let content: string
  try {
    content = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  }
  catch {
    throw new Error('该文件不是有效的 UTF-8 文本，无法以纯文本打开')
  }
  if (content.includes('\0'))
    throw new Error('该文件包含空字符，无法以纯文本打开')
  return content
}

/**
 * @description 读取工作区中允许预览的图片或 PDF 文件。
 * @param core 存储上下文。
 * @param paperId 条目 id。
 * @param workspaceRoot 工作区相对附件目录的路径。
 * @param fileName 工作区内的媒体文件相对路径。
 * @returns 文件原始字节。
 * @remarks 只允许共享预览类型清单中的文件，并拒绝越界路径与软链接。
 */
export async function readWorkspaceAsset(
  core: Core,
  paperId: string,
  workspaceRoot: string,
  fileName: string,
): Promise<Buffer> {
  if (!getLatexWorkspacePreviewInfo(fileName))
    throw new Error('该文件类型不支持预览')
  const root = workspaceDirectory(core, paperId, workspaceRoot)
  return readFile(workspaceFile(root, fileName))
}

/**
 * @description 将文本安全写回当前附件文件。
 * @param core 存储上下文。
 * @param paperId 条目 id。
 * @param workspaceRoot 工作区相对附件目录的路径。
 * @param fileName 工作区内的文本相对路径。
 * @param content 编辑器中的完整文本。
 * @returns 是否保存成功。
 */
export async function saveSource(
  core: Core,
  paperId: string,
  workspaceRoot: string,
  fileName: string,
  content: string,
): Promise<{ ok: boolean }> {
  if (!isSourceFile(fileName) && getLatexWorkspacePreviewInfo(fileName))
    throw new Error('该文件类型使用资源预览打开')
  if (content.includes('\0'))
    throw new Error('文本内容不能包含空字符')
  const target = workspaceFile(workspaceDirectory(core, paperId, workspaceRoot), fileName)
  const temp = join(dirname(target), `.${basename(target)}.${Date.now()}.tmp`)
  try {
    await writeFile(temp, content, 'utf8')
    await rename(temp, target)
    return { ok: true }
  }
  catch (e) {
    await rm(temp, { force: true })
    throw e
  }
}

/**
 * @description 编译指定 LaTeX 文件到设备临时目录，并结束同一工作区中已启动的旧编译。
 * @param core 存储上下文。
 * @param paperId 条目 id。
 * @param workspaceRoot 工作区相对附件目录的路径。
 * @param entryFile 工作区内的 `.tex` 编译入口。
 * @param skipImages 是否在编译副本中跳过普通图片。
 * @param emit 主进程事件发射器。
 * @returns 编译状态与有限长度日志；引擎以零退出码生成 PDF 时返回文件名，引擎或目录未配置时返回 `needsSetup`。
 * @remarks 子进程使用 `--untrusted` 禁止文档启用 shell-escape；错误继续策略由全局设置控制。
 */
export async function compile(
  core: Core,
  paperId: string,
  workspaceRoot: string,
  entryFile: string,
  skipImages: boolean,
  emit: Emitter,
): Promise<LatexCompileResult> {
  if (process.platform !== 'win32' || process.arch !== 'x64')
    throw new Error('LaTeX 编辑器目前只支持 Windows x64')
  const root = workspaceDirectory(core, paperId, workspaceRoot)
  if (extname(entryFile).toLowerCase() !== '.tex')
    throw new Error('编译入口必须是 .tex 文件')
  workspaceFile(root, entryFile)
  const { directory, cacheDirectory, continueOnError } = engineSettings(core)
  const executable = directory
    ? executablePath(directory)
    : ''
  if (!executable || !existsSync(executable))
    return { ok: false, needsSetup: true }
  if (!cacheDirectory || !isAbsolute(cacheDirectory))
    return { ok: false, needsSetup: true }
  const output = previewFile(paperId, workspaceRoot, entryFile)
  const synctexPath = previewSynctexPath(paperId, workspaceRoot, entryFile)
  const outputDir = dirname(output)
  await mkdir(outputDir, { recursive: true })
  await mkdir(cacheDirectory, { recursive: true })
  await access(cacheDirectory, constants.W_OK)
  const key = `${paperId}::${workspaceRoot}`
  return queueCompile(key, async () => {
    const previous = activeCompiles.get(key)
    if (previous) {
      previous.cancelled = true
      previous.child.kill()
      await previous.done
    }

    await remove(output)
    // synctex.gz 与 PDF 同生同灭：开编译先清掉上一轮产物，失败时不留过期反查数据
    await rm(synctexPath, { force: true }).catch((error: unknown) => {
      latexLog.warn(`清理上一轮 synctex 数据失败：${String(error)}`)
    })
    const env = await tectonicEnvironment()
    env.TECTONIC_CACHE_DIR = resolve(cacheDirectory)
    let input = pathParts(entryFile).join(sep)
    let stagingRoot = ''
    if (skipImages) {
      const sourcePath = workspaceFile(root, entryFile)
      const source = await readFile(sourcePath, 'utf8')
      const stagedSource = addImageDraft(source)
      stagingRoot = await mkdtemp(join(outputDir, '.paperbrain-source-'))
      try {
        // 整个工作区拷入临时根再覆写入口:无论 Tectonic 以输入目录还是工作目录作为
        // 相对资源搜索根,子文件/bib/sty 都能解析,不依赖其源根语义
        await copy(root, stagingRoot)
        const stagedPath = join(stagingRoot, ...pathParts(entryFile))
        await mkdir(dirname(stagedPath), { recursive: true })
        await writeFile(stagedPath, stagedSource, 'utf8')
        input = stagedPath
      }
      catch (error) {
        await remove(stagingRoot).catch((cleanupError: unknown) => {
          latexLog.warn(`清理图片预览源码失败: ${String((cleanupError as Error)?.message ?? cleanupError)}`)
        })
        throw error
      }
    }
    const args = [
      '-X',
      'compile',
      '--print',
      '--untrusted',
      '--synctex',
    ]
    if (continueOnError)
      args.push('-Z', 'continue-on-errors')
    args.push('--outdir', outputDir, input)
    const result = await new Promise<LatexCompileResult>((finish) => {
      const child = spawn(executable, args, {
        cwd: root,
        env,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      let resolveDone = (): void => undefined
      const done = new Promise<void>((resolveTask) => {
        resolveDone = resolveTask
      })
      const task = { child, cancelled: false, done }
      activeCompiles.set(key, task)
      let logText = ''
      let hasErrors = false
      let settled = false
      const complete = (result: LatexCompileResult): void => {
        if (settled)
          return
        settled = true
        const cleanup = stagingRoot
          ? remove(stagingRoot).catch((error: unknown) => {
              latexLog.warn(`清理图片预览源码失败: ${String((error as Error)?.message ?? error)}`)
            })
          : Promise.resolve()
        void cleanup.then(() => finish(result))
      }
      const consume = (stream: NodeJS.ReadableStream): void => {
        stream.on('data', (chunk: Buffer) => {
          const text = chunk.toString()
          logText = `${logText}${text}`.slice(-MAX_COMPILE_LOG)
          emit('latex-compile-output', { paperId, workspaceRoot, text })
        })
      }
      if (child.stdout)
        consume(child.stdout)
      if (child.stderr) {
        consume(child.stderr)
        // Tectonic 将可恢复错误的汇总写为 stderr 警告，此时仍可能成功退出。
        const diagnostics = createInterface({ input: child.stderr, crlfDelay: Infinity })
        diagnostics.on('line', (line) => {
          if (/^(?:error:|warning: errors were issued by (?:the TeX engine|BibTeX), but were ignored\b)/i.test(stripVTControlCharacters(line)))
            hasErrors = true
        })
        diagnostics.on('error', (error) => {
          hasErrors = true
          latexLog.warn(`读取 Tectonic 错误诊断失败：${String(error)}`)
        })
      }
      child.once('error', (e) => {
        if (activeCompiles.get(key) === task)
          activeCompiles.delete(key)
        resolveDone()
        complete({
          ok: false,
          log: String(e.message || e),
        })
      })
      child.once('close', (code, signal) => {
        if (activeCompiles.get(key) === task)
          activeCompiles.delete(key)
        resolveDone()
        if (task.cancelled || signal) {
          complete({
            ok: false,
            log: task.cancelled
              ? '编译已取消'
              : logText.trim() || `Tectonic 被信号终止：${signal}`,
          })
          return
        }
        if (code === 0 && existsSync(output)) {
          complete({
            ok: !hasErrors,
            pdfName: basename(output),
            log: logText.trim(),
          })
        }
        else {
          complete({
            ok: false,
            log: logText.trim()
              || (code === 0
                ? '未找到编译 PDF'
                : `Tectonic 退出码：${code}`),
          })
        }
      })
    })
    if (!result.pdfName) {
      await rm(output, { force: true }).catch((error: unknown) => {
        latexLog.warn(`清理未完成的编译 PDF 失败：${String(error)}`)
      })
      await rm(synctexPath, { force: true }).catch((error: unknown) => {
        latexLog.warn(`清理未完成的 synctex 数据失败：${String(error)}`)
      })
    }
    const stagedKey = `${paperId}::${workspaceRoot}::${entryFile}`
    if (result.pdfName && skipImages)
      stagedSynctexCompiles.set(stagedKey, stagingRoot)
    else
      stagedSynctexCompiles.delete(stagedKey)
    return result
  })
}

// 跳图预览注入入口文件 preamble 的设置块；反查行号回移的行数也取自这里，保持单一来源。
const IMAGE_DRAFT_PREAMBLE = String.raw`\makeatletter
\@ifpackageloaded{graphicx}{\setkeys{Gin}{draft}}{}
\@ifpackageloaded{graphics}{\setkeys{Gin}{draft}}{}
\@ifpackageloaded{pdfpages}{%
  \let\PaperBrainOriginalIncludePdf\includepdf
  \renewcommand{\includepdf}[2][]{%
    \begingroup
    \setkeys{Gin}{draft=false}%
    \PaperBrainOriginalIncludePdf[#1]{#2}%
    \endgroup
  }%
}{}
\makeatother
`

/**
 * @description 跳图暂存注入的 preamble 行数。
 */
function imageDraftPreambleLines(): number {
  return IMAGE_DRAFT_PREAMBLE.split('\n').length - 1
}

/**
 * @description 在编译副本中启用普通图片占位，并让 `pdfpages` 导入的页面保留原样。
 * @param source LaTeX 主文件源码。
 * @returns 在文档正文前加入图片预览设置后的源码。
 */
function addImageDraft(source: string): string {
  const documentStart = /^[\t ]*\\begin\s*\{document\}/m
  const insertionPoint = source.search(documentStart)
  if (insertionPoint < 0)
    throw new Error('跳过图片编译需要主文件包含 \\begin{document}')
  return `${source.slice(0, insertionPoint)}${IMAGE_DRAFT_PREAMBLE}${source.slice(insertionPoint)}`
}

/**
 * @description 让 Tectonic 子进程使用与 PaperBrain 网络会话相同的 HTTP(S) 代理。
 * @returns 继承的环境变量与当前解析出的代理设置。
 */
async function tectonicEnvironment(): Promise<NodeJS.ProcessEnv> {
  const env: NodeJS.ProcessEnv = { ...process.env }
  for (const key of [
    'HTTP_PROXY',
    'HTTPS_PROXY',
    'ALL_PROXY',
    'http_proxy',
    'https_proxy',
    'all_proxy',
  ]) delete env[key]
  let proxy = ''
  try {
    proxy = await session.defaultSession.resolveProxy('https://github.com')
  }
  catch (e) {
    latexLog.warn(`解析 Tectonic 网络代理失败: ${String((e as Error)?.message ?? e)}`)
  }
  const first = proxy.split(';').map(part => part.trim()).find(part => part && part.toUpperCase() !== 'DIRECT') ?? ''
  if (!first)
    return env
  const match = /^(PROXY|HTTPS|SOCKS|SOCKS4|SOCKS5)\s+(\S.*)$/i.exec(first)
  let proxyUrl = ''
  if (match) {
    const scheme = match[1].toUpperCase().startsWith('SOCKS')
      ? match[1].toLowerCase()
      : 'http'
    proxyUrl = `${scheme}://${match[2]}`
  }
  else if (/^(?:https?|socks5?):\/\//i.test(first)) {
    proxyUrl = first
  }
  if (proxyUrl) {
    env.HTTP_PROXY = proxyUrl
    env.HTTPS_PROXY = proxyUrl
    env.http_proxy = proxyUrl
    env.https_proxy = proxyUrl
  }
  return env
}

/**
 * @description 按条目与工作区取消正在运行的 Tectonic 编译。
 * @param paperId 条目 id。
 * @param workspaceRoot 工作区相对附件目录的路径。
 * @returns 是否找到了运行中的编译。
 */
export function cancelCompile(paperId: string, workspaceRoot: string): { cancelled: boolean } {
  const task = activeCompiles.get(`${paperId}::${workspaceRoot}`)
  if (!task)
    return { cancelled: false }
  task.cancelled = true
  task.child.kill()
  return { cancelled: true }
}

/**
 * @description 应用退出时结束所有 Tectonic 子进程。
 */
export function cancelAllCompiles(): void {
  for (const task of activeCompiles.values()) {
    task.cancelled = true
    task.child.kill()
  }
  activeCompiles.clear()
}

/**
 * @description 读取当前工作区入口文件对应的临时 PDF。
 * @param core 存储上下文。
 * @param paperId 条目 id。
 * @param workspaceRoot 工作区相对附件目录的路径。
 * @param entryFile 工作区内的 `.tex` 入口文件。
 * @returns PDF 文件字节。
 */
export async function readPreview(
  core: Core,
  paperId: string,
  workspaceRoot: string,
  entryFile: string,
): Promise<Buffer> {
  workspaceDirectory(core, paperId, workspaceRoot)
  const target = previewFile(paperId, workspaceRoot, entryFile)
  // 缺失统一给业务提示:lstat 的 ENOENT 原文携带本机临时目录路径
  let st
  try {
    st = lstatSync(target)
  }
  catch {
    throw new Error('预览 PDF 不存在，请重新编译')
  }
  if (!st.isFile() || st.isSymbolicLink())
    throw new Error('预览 PDF 不存在，请重新编译')
  return readFile(target)
}

/**
 * @description 规整相对路径形态：统一分隔符并剥离 `./` 前缀。
 * @param value 相对路径原文。
 * @returns 可通过 pathParts 校验的相对路径；空串或仍带根符号时为 null。
 */
function normalizeSynctexPath(value: string): string | null {
  const normalized = value.replaceAll('\\', '/').replace(/^(?:\.\/)+/, '')
  if (!normalized || normalized.startsWith('/'))
    return null
  return normalized
}

/**
 * @description 将 synctex Input 记录的源文件路径映射为工作区相对路径。
 * @param value Input 记录中的原始路径。
 * @param root 工作区绝对路径。
 * @param stagingRoot 跳图暂存根绝对路径，未走暂存编译时为空串。
 * @returns 可通过 pathParts 校验的相对路径；相对路径原样规整，绝对路径按暂存根、
 *   工作区根的顺序剥前缀，两者都不匹配时为 null。
 * @remarks Tectonic 将入口文件规整为绝对路径写入 Input 记录；跳图暂存编译的记录
 *   指向工作区镜像目录，剥前缀后与工作区同构。
 */
function resolveSynctexFileName(value: string, root: string, stagingRoot: string): string | null {
  const unified = value.replaceAll('\\', '/')
  if (!isAbsolute(unified))
    return normalizeSynctexPath(unified)
  const bases = stagingRoot
    ? [stagingRoot, root]
    : [root]
  for (const base of bases) {
    let rel: string
    try {
      rel = relative(base, unified)
    }
    catch {
      continue
    }
    if (!rel || rel.split(sep).includes('..') || isAbsolute(rel))
      continue
    const fileName = normalizeSynctexPath(rel)
    if (fileName)
      return fileName
  }
  return null
}

/**
 * @description 读取入口文件中跳图 preamble 的注入行号（与 addImageDraft 使用同一正则）。
 * @param root 工作区绝对路径。
 * @param entryFile 工作区内的 `.tex` 入口文件。
 * @returns 一基注入行号；读取失败或缺少 `\begin{document}` 时为 null。
 */
async function stagedInsertionLine(root: string, entryFile: string): Promise<number | null> {
  let source: string
  try {
    source = await readFile(workspaceFile(root, entryFile), 'utf8')
  }
  catch (e) {
    latexLog.warn(`读取跳图编译入口失败：${entryFile}: ${String((e as Error)?.message ?? e)}`)
    return null
  }
  const match = /^[\t ]*\\begin\s*\{document\}/m.exec(source)
  if (!match)
    return null
  return source.slice(0, match.index).split('\n').length
}

/**
 * @description 反查预览 PDF 上的一个点对应的源码位置。
 * @param core 存储上下文。
 * @param paperId 条目 id。
 * @param workspaceRoot 工作区相对附件目录的路径。
 * @param entryFile 工作区内的 `.tex` 编译入口。
 * @param pageNumber 一基页码。
 * @param x 页面左上原点的横坐标（PDF bp）。
 * @param y 页面左上原点的纵坐标（PDF bp）。
 * @returns 命中源码位置，或区分「缺少同步数据」与「该区域无源码记录」的失败状态。
 * @remarks Input 记录的路径既可能是入口文件的绝对路径，也可能是子文件的相对路径，
 *   统一映射回工作区相对路径后再校验存在性；跳图暂存编译会在入口文件
 *   `\begin{document}` 前注入固定行数的 preamble，命中主文件时行号需按注入点回移。
 */
export async function synctexEdit(
  core: Core,
  paperId: string,
  workspaceRoot: string,
  entryFile: string,
  pageNumber: number,
  x: number,
  y: number,
): Promise<LatexSynctexEditResult> {
  if (!Number.isInteger(pageNumber) || pageNumber < 1 || !Number.isFinite(x) || !Number.isFinite(y))
    throw new Error('反查坐标无效')
  const root = workspaceDirectory(core, paperId, workspaceRoot)
  if (extname(entryFile).toLowerCase() !== '.tex')
    throw new Error('编译入口必须是 .tex 文件')
  workspaceFile(root, entryFile)
  let data: Buffer
  try {
    data = await readFile(previewSynctexPath(paperId, workspaceRoot, entryFile))
  }
  catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT')
      return { status: 'missing' }
    throw e
  }
  let outcome: ReturnType<typeof querySynctexSourceHit>
  try {
    outcome = querySynctexSourceHit(data, pageNumber, x, y)
  }
  catch (e) {
    latexLog.warn(`解析 synctex 数据失败：${entryFile}: ${String((e as Error)?.message ?? e)}`)
    return { status: 'missing' }
  }
  const hit = outcome.hit
  if (!hit)
    return { status: 'unmapped' }
  const rawPath = outcome.inputPaths.get(hit.tag)
  if (!rawPath) {
    latexLog.warn(`synctex 标签缺少 Input 记录：tag=${hit.tag} entry=${entryFile}`)
    return { status: 'unmapped' }
  }
  const stagedKey = `${paperId}::${workspaceRoot}::${entryFile}`
  const fileName = resolveSynctexFileName(rawPath, root, stagedSynctexCompiles.get(stagedKey) ?? '')
  if (!fileName) {
    latexLog.warn(`synctex 源文件路径无效：${rawPath} entry=${entryFile}`)
    return { status: 'unmapped' }
  }
  let validTarget = false
  try {
    validTarget = existsSync(join(root, ...pathParts(fileName)))
  }
  catch {
    validTarget = false
  }
  if (!validTarget) {
    latexLog.warn(`synctex 源文件路径无效：${rawPath} entry=${entryFile}`)
    return { status: 'unmapped' }
  }
  // 跳图暂存只改写入口文件：仅命中入口文件时回移行号；内存无记录时按全局开关回退
  let lineNumber = hit.line
  const staged = stagedSynctexCompiles.has(stagedKey)
    || (getSettings(core) as Record<string, unknown>).latexSkipImages === true
  // 比较前双侧经同一规整：synctex 输入与入口记录可能出现 ./ 前缀等形态差
  if (staged && normalizeSynctexPath(fileName) === normalizeSynctexPath(entryFile)) {
    const insertionLine = await stagedInsertionLine(root, entryFile)
    if (insertionLine !== null && lineNumber >= insertionLine)
      lineNumber -= imageDraftPreambleLines()
  }
  return {
    status: 'ok',
    fileName,
    lineNumber: Math.max(lineNumber, 1),
    columnNumber: Math.max(hit.column, 1),
  }
}

/**
 * @description 将当前预览 PDF 复制到工作区根目录并登记为附件。
 * @param core 存储上下文。
 * @param paperId 条目 id。
 * @param workspaceRoot 工作区相对附件目录的路径。
 * @param entryFile 工作区内的 `.tex` 入口文件。
 * @returns 已登记 PDF 的附件相对路径。
 */
export async function savePreviewToAttachment(
  core: Core,
  paperId: string,
  workspaceRoot: string,
  entryFile: string,
): Promise<{ fileName: string }> {
  const root = workspaceDirectory(core, paperId, workspaceRoot)
  const source = previewFile(paperId, workspaceRoot, entryFile)
  const st = lstatSync(source)
  if (!st.isFile() || st.isSymbolicLink())
    throw new Error('预览 PDF 不存在，请重新编译')
  const baseName = basename(entryFile, extname(entryFile))
  let index = 1
  let fileName = ''
  let target = ''
  while (true) {
    const leaf = index === 1
      ? `${baseName}.pdf`
      : `${baseName} (${index}).pdf`
    fileName = workspaceRoot
      ? `${workspaceRoot}/${leaf}`
      : leaf
    target = attachmentPath(core, paperId, fileName)
    if (!existsSync(target) && !getAttachmentByItem(core.handle, paperId, fileName))
      break
    index++
  }
  await mkdir(root, { recursive: true })
  let created = false
  try {
    await writeFile(target, await readFile(source), { flag: 'wx' })
    created = true
    insertAttachment(core.handle, paperId, 'pdf', fileName, { isMain: false })
  }
  catch (e) {
    // 只清本次创建的文件：写失败（如 EEXIST）时 target 可能属于并发保存/用户
    if (created)
      await rm(target, { force: true })
    throw e
  }
  return { fileName }
}

/**
 * @description 删除超过保留时长的临时 LaTeX 预览文件，并清理空目录。
 * @param retentionValue 设备设置中的保留天数。
 */
export function cleanupPreviews(retentionValue: unknown): void {
  const allowed = LATEX_PREVIEW_RETENTION_DAYS as readonly number[]
  const requested = Number(retentionValue)
  const days = allowed.includes(requested)
    ? requested
    : LATEX_PREVIEW_RETENTION_DEFAULT
  const root = join(app.getPath('temp'), 'PaperBrain', 'latex-preview')
  if (!existsSync(root))
    return
  const cutoff = Date.now() - days * 24 * 60 * 60 * 1000
  const visit = (folder: string): boolean => {
    let children: Dirent[]
    try {
      children = readdirSync(folder, { withFileTypes: true })
    }
    catch (e) {
      latexLog.warn(`临时预览目录清理失败: ${folder}: ${String((e as Error)?.message ?? e)}`)
      return false
    }
    for (const child of children) {
      const target = join(folder, child.name)
      if (child.isSymbolicLink())
        continue
      if (child.isDirectory()) {
        if (visit(target))
          rmdirSync(target)
        continue
      }
      if (!child.isFile())
        continue
      try {
        if (lstatSync(target).mtimeMs < cutoff)
          rmSync(target, { force: true })
      }
      catch (e) {
        latexLog.warn(`临时预览文件删除失败: ${target}: ${String((e as Error)?.message ?? e)}`)
      }
    }
    return readdirSync(folder).length === 0
  }
  try {
    if (visit(root))
      rmdirSync(root)
  }
  catch (e) {
    latexLog.warn(`临时预览清理失败: ${String((e as Error)?.message ?? e)}`)
  }
}

/**
 * @description 启动清理：恢复中断安装留下的 tectonic.exe.previous，删除崩溃遗留的临时下载目录。
 * @param core 存储上下文。
 */
export function cleanupEngineArtifacts(core: Core): void {
  try {
    const { directory } = engineSettings(core)
    if (directory) {
      const target = executablePath(directory)
      const backup = join(resolve(directory), 'tectonic.exe.previous')
      if (existsSync(backup)) {
        if (existsSync(target))
          rmSync(backup, { force: true })
        else renameSync(backup, target)
      }
    }
  }
  catch (e) {
    latexLog.warn(`Tectonic 引擎备份恢复失败: ${String((e as Error)?.message ?? e)}`)
  }
  try {
    const temp = app.getPath('temp')
    for (const name of readdirSync(temp)) {
      if (!name.startsWith('paperbrain-tectonic-'))
        continue
      rmSync(join(temp, name), { recursive: true, force: true })
    }
  }
  catch (e) {
    latexLog.warn(`Tectonic 临时目录清理失败: ${String((e as Error)?.message ?? e)}`)
  }
}
