import { type ChildProcess, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { basename, dirname, extname, isAbsolute, join, parse, relative, resolve, sep } from 'node:path'
import { createInterface } from 'node:readline'
import { stripVTControlCharacters } from 'node:util'
import { copyNamedAttachment, getAttachmentByItem, listAttachmentRows } from '@main/domains/attachments'
import { type SynctexJob, type SynctexQueryOutcome } from '@main/domains/latex/synctex'
import { getSettings } from '@main/domains/settings'
import { type Core, type Emitter } from '@main/infra/core'
import { attachmentPath } from '@main/infra/paths'
import { serialWorker } from '@main/infra/serialWorker'
import { sanitizeId } from '@shared/lib/sanitize'
import { LATEX_PREVIEW_RETENTION_DAYS, LATEX_PREVIEW_RETENTION_DEFAULT } from '@shared/lib/settingsMeta'
import { type LatexCompileResult, type LatexSynctexEditResult, type LatexSynctexPoint } from '@shared/types'
import { app, BrowserWindow, dialog, type SaveDialogOptions, session } from 'electron'
import log from 'electron-log/main'
import { access, constants, copy, type Dirent, existsSync, lstatSync, mkdir, mkdtemp, readdirSync, readFile, remove, renameSync, rm, rmdirSync, rmSync, writeFile } from 'fs-extra'
import { engineSettings, executablePath } from './engine'
import { pathParts, workspaceAttachmentName, workspaceDirectory, workspaceFile } from './workspacePaths'

const querySynctex = serialWorker<SynctexJob, SynctexQueryOutcome>(join(__dirname, 'synctexWorker.js'))
const latexLog = log.scope('latex')
const MAX_COMPILE_LOG = 80_000

interface CompileSession {
  child?: ChildProcess
  cancelled: boolean
}

const activeCompiles = new Map<string, CompileSession>()
const compileQueues = new Map<string, Promise<unknown>>()
const stagedSynctexCompiles = new Map<string, string>()
const previewOwners = new Map<string, string>()
const partialPreviews = new Set<string>()

/**
 * @description 同工作区编译串行队列。
 * @param key 论文与工作区键。
 * @param task 编译任务。
 * @returns 本轮编译结果。
 */
function queueCompile<T>(key: string, task: (session: CompileSession) => Promise<T>): Promise<T> {
  const session = activeCompiles.get(key) ?? { cancelled: false }
  activeCompiles.set(key, session)
  const previous = compileQueues.get(key) ?? Promise.resolve()
  const next = previous.catch(() => undefined).then(() => task(session))
  compileQueues.set(key, next)
  void next
    .catch(() => undefined)
    .finally(() => {
      if (compileQueues.get(key) === next) {
        compileQueues.delete(key)
        activeCompiles.delete(key)
      }
    })
  return next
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
  if (process.arch !== 'x64')
    throw new Error('LaTeX 编辑器目前只支持 Windows x64')
  const root = workspaceDirectory(core, paperId, workspaceRoot)
  if (extname(entryFile).toLowerCase() !== '.tex')
    throw new Error('编译入口必须是 .tex 文件')
  workspaceFile(root, entryFile, '编译入口')
  const { directory, cacheDirectory, continueOnError } = engineSettings(core)
  const executable = directory
    ? executablePath(directory)
    : ''
  if (!executable || !existsSync(executable))
    return { ok: false, needsSetup: true }
  if (!cacheDirectory || !isAbsolute(cacheDirectory))
    return { ok: false, needsSetup: true }
  const output = previewFile(paperId, workspaceRoot, entryFile)
  const owner = getAttachmentByItem(core.handle, paperId, workspaceAttachmentName(workspaceRoot, entryFile))?.id
  const synctexPath = previewSynctexPath(paperId, workspaceRoot, entryFile)
  const outputDir = dirname(output)
  const key = `${paperId}::${workspaceRoot}`
  return queueCompile(key, async (task) => {
    if (task.cancelled)
      return { ok: false, log: '编译已取消' }
    await mkdir(outputDir, { recursive: true })
    await mkdir(cacheDirectory, { recursive: true })
    await access(cacheDirectory, constants.W_OK)
    const env = await tectonicEnvironment()
    env.TECTONIC_CACHE_DIR = resolve(cacheDirectory)
    let input = pathParts(entryFile).join(sep)
    let stagingRoot = ''
    const buildDir = await mkdtemp(join(outputDir, '.paperbrain-build-'))
    const nextPdf = join(buildDir, basename(output))
    try {
      if (skipImages) {
        const sourcePath = workspaceFile(root, entryFile)
        const source = await readFile(sourcePath, 'utf8')
        const stagedSource = addImageDraft(source)
        stagingRoot = await mkdtemp(join(outputDir, '.paperbrain-source-'))
        // 整个工作区拷入临时根再覆写入口:无论 Tectonic 以输入目录还是工作目录作为
        // 相对资源搜索根,子文件/bib/sty 都能解析,不依赖其源根语义
        await copy(root, stagingRoot)
        const stagedPath = join(stagingRoot, ...pathParts(entryFile))
        await mkdir(dirname(stagedPath), { recursive: true })
        await writeFile(stagedPath, stagedSource, 'utf8')
        input = stagedPath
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
      args.push('--outdir', buildDir, input)
      if (task.cancelled)
        return { ok: false, log: '编译已取消' }
      const result = await new Promise<LatexCompileResult>((finish) => {
        const child = spawn(executable, args, {
          cwd: root,
          env,
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'pipe'],
        })
        task.child = child
        let logText = ''
        let hasErrors = false
        let settled = false
        const complete = (result: LatexCompileResult): void => {
          if (settled)
            return
          settled = true
          task.child = undefined
          finish(result)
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
          complete({
            ok: false,
            log: String(e.message || e),
          })
        })
        child.once('close', (code, signal) => {
          if (task.cancelled || signal) {
            complete({
              ok: false,
              log: task.cancelled
                ? '编译已取消'
                : logText.trim() || `Tectonic 被信号终止：${signal}`,
            })
            return
          }
          if (code === 0 && existsSync(nextPdf)) {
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
      if (!result.pdfName)
        return result
      // 已有完整预览时保留对应的 PDF 与 SyncTeX，避免显示和导出不同版本。
      if (!result.ok && !partialPreviews.has(output) && existsSync(output)
        && (!owner || !previewOwners.has(output) || previewOwners.get(output) === owner)) {
        return { ok: false, log: result.log }
      }
      publishPreview(nextPdf, output, synctexPath)
      if (result.ok)
        partialPreviews.delete(output)
      else
        partialPreviews.add(output)
      const stagedKey = `${paperId}::${workspaceRoot}::${entryFile}`
      if (skipImages)
        stagedSynctexCompiles.set(stagedKey, stagingRoot)
      else
        stagedSynctexCompiles.delete(stagedKey)
      if (owner)
        previewOwners.set(output, owner)
      else
        previewOwners.delete(output)
      emit('latex-preview-changed', { paperId })
      return result
    }
    finally {
      for (const folder of [buildDir, stagingRoot].filter(Boolean)) {
        await remove(folder).catch((error: unknown) => {
          latexLog.warn(`清理临时编译目录失败：${String(error)}`)
        })
      }
    }
  })
}

/**
 * @description 同步切换反查数据和预览，最后替换 PDF。替换失败时恢复原反查数据。
 */
function publishPreview(nextPdf: string, output: string, synctexPath: string): void {
  const nextSync = join(dirname(nextPdf), basename(synctexPath))
  const backup = join(dirname(nextPdf), '.previous-sync')
  const pdf = lstatSync(nextPdf)
  const sync = lstatSync(nextSync, { throwIfNoEntry: false })
  if (!pdf.isFile() || !pdf.size || (sync && !sync.isFile()))
    throw new Error('编译产物无效')
  const hadSync = existsSync(synctexPath)
  if (hadSync)
    renameSync(synctexPath, backup)
  try {
    if (sync)
      renameSync(nextSync, synctexPath)
    renameSync(nextPdf, output)
  }
  catch (error) {
    if (hadSync)
      renameSync(backup, synctexPath)
    else if (sync)
      rmSync(synctexPath, { force: true })
    throw error
  }
}

/**
 * @description 按登记的源码路径查找最近生成的预览。工作区和入口合并后即为附件相对路径。
 * @returns 无源码时返回 undefined，有源码但无预览时返回可回读封面的入口标识列表。
 */
export function latestPreview(core: Core, paperId: string) {
  let latest: { id: string, ext: string, fileName: string, size: number, mtimeMs: number } | null = null
  const sources: string[] = []
  for (const row of listAttachmentRows(core.handle, paperId)) {
    const fileName = String(row.fileName)
    if (!/\.tex$/i.test(fileName))
      continue
    try {
      if (!existsSync(attachmentPath(core, paperId, fileName)))
        continue
      const id = `latex:${String(row.id)}`
      sources.push(id)
      const output = previewFile(paperId, '', fileName)
      if (previewOwners.get(output) !== String(row.id))
        continue
      const stat = lstatSync(output, { throwIfNoEntry: false })
      if (!stat?.isFile() || !stat.size || (latest && latest.mtimeMs >= stat.mtimeMs))
        continue
      latest = {
        id,
        ext: 'tex',
        fileName,
        size: stat.size,
        mtimeMs: stat.mtimeMs,
      }
    }
    catch (error) {
      latexLog.warn('读取编译预览信息失败', paperId, fileName, error)
    }
  }
  return sources.length
    ? latest ?? sources
    : undefined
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
  const key = `${paperId}::${workspaceRoot}`
  const task = activeCompiles.get(key)
  if (!task)
    return { cancelled: false }
  task.cancelled = true
  activeCompiles.delete(key)
  task.child?.kill()
  return { cancelled: true }
}

/**
 * @description 应用退出时结束所有 Tectonic 子进程。
 */
export function cancelAllCompiles(): void {
  for (const task of activeCompiles.values()) {
    task.cancelled = true
    task.child?.kill()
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
 * @description 将当前编译预览另存到用户在系统对话框中选择的位置。
 * @returns 保存后的文件名，取消时返回 null。
 */
export async function savePreviewAs(core: Core, paperId: string, workspaceRoot: string, entryFile: string): Promise<string | null> {
  const owner = BrowserWindow.getFocusedWindow()
  const pdf = await readPreview(core, paperId, workspaceRoot, entryFile)
  const options: SaveDialogOptions = {
    title: 'PDF 另存为',
    defaultPath: `${parse(entryFile).name}.pdf`,
    filters: [
      {
        name: 'PDF 文档',
        extensions: ['pdf'],
      },
    ],
    properties: ['showOverwriteConfirmation'],
  }
  const { canceled, filePath } = owner && !owner.isDestroyed()
    ? await dialog.showSaveDialog(owner, options)
    : await dialog.showSaveDialog(options)
  if (canceled || !filePath)
    return null
  if (!isAbsolute(filePath) || extname(filePath).toLowerCase() !== '.pdf')
    throw new Error('请选择 .pdf 文件')
  const temporary = join(dirname(filePath), `.paperbrain-${randomUUID()}.tmp`)
  try {
    await writeFile(temporary, pdf, { flag: 'wx' })
    renameSync(temporary, filePath)
  }
  finally {
    await rm(temporary, { force: true }).catch((error: unknown) => {
      latexLog.warn(`清理另存为临时文件失败：${String(error)}`)
    })
  }
  return basename(filePath)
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
 * @description 查询指定源文件中最接近大纲行的预览位置。
 * @returns 页面坐标，缺少同步数据或同文件记录时返回空值。
 */
export async function synctexView(
  core: Core,
  paperId: string,
  workspaceRoot: string,
  entryFile: string,
  fileName: string,
  lineNumber: number,
): Promise<LatexSynctexPoint | null> {
  if (!Number.isSafeInteger(lineNumber) || lineNumber < 1)
    throw new Error('源码行号无效')
  if (extname(entryFile).toLowerCase() !== '.tex')
    throw new Error('编译入口必须是 .tex 文件')
  const root = workspaceDirectory(core, paperId, workspaceRoot)
  const entry = workspaceFile(root, entryFile)
  const source = workspaceFile(root, fileName)
  const stagingRoot = stagedSynctexCompiles.get(`${paperId}::${workspaceRoot}::${entryFile}`)
  const staged = stagingRoot || (getSettings(core) as Record<string, unknown>).latexSkipImages === true
  if (staged && !relative(entry, source)) {
    const insertion = await stagedInsertionLine(root, entryFile)
    if (insertion !== null && lineNumber >= insertion)
      lineNumber += imageDraftPreambleLines()
  }
  try {
    const result = await querySynctex({
      path: previewSynctexPath(paperId, workspaceRoot, entryFile),
      root,
      stagingRoot,
      fileName,
      lineNumber,
    })
    return result.point ?? null
  }
  catch (error) {
    latexLog.warn(`查询 PDF 位置失败：${fileName}: ${String(error)}`)
    return null
  }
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
  let outcome: SynctexQueryOutcome
  try {
    outcome = await querySynctex({
      path: previewSynctexPath(paperId, workspaceRoot, entryFile),
      pageNumber,
      x,
      y,
    })
  }
  catch (e) {
    latexLog.warn(`解析 synctex 数据失败：${entryFile}: ${String((e as Error)?.message ?? e)}`)
    return { status: 'missing' }
  }
  if (outcome.missing)
    return { status: 'missing' }
  const hit = outcome.hit
  if (!hit)
    return { status: 'unmapped' }
  const rawPath = outcome.rawPath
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
  const preferred = workspaceRoot
    ? `${workspaceRoot}/${baseName}.pdf`
    : `${baseName}.pdf`
  await mkdir(root, { recursive: true })
  const fileName = await copyNamedAttachment(core, paperId, preferred, source, { isMain: false })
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
        if (lstatSync(target).mtimeMs < cutoff) {
          rmSync(target, { force: true })
          partialPreviews.delete(target)
          previewOwners.delete(target)
        }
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
