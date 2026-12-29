import { spawn } from 'node:child_process'
import { isAbsolute, join, resolve } from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { getSettings } from '@main/domains/settings'
import { type Core, type Emitter } from '@main/infra/core'
import { appFetch } from '@main/infra/proxy'
import { type LatexEngineStatus } from '@shared/types'
import { app } from 'electron'
import log from 'electron-log/main'
import { access, constants, createWriteStream, existsSync, lstatSync, mkdirSync, mkdtemp, readdirSync, renameSync, rm, rmSync } from 'fs-extra'
import { extractExecutable } from './tectonicArchive'

const latexLog = log.scope('latex')

let activeEngineInstall: AbortController | null = null

interface ReleaseAsset { name?: string, browser_download_url?: string }
interface GithubRelease { tag_name?: string, assets?: ReleaseAsset[] }

/**
 * @description 读取当前设备的 Tectonic 设置。
 * @param core 存储上下文。
 * @returns 引擎目录、宏包缓存目录与错误继续策略。
 */
export function engineSettings(core: Core): {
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
export function executablePath(directory: string): string {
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
  if (process.arch !== 'x64') {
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
    let lastProgress = -Infinity
    armStallTimer()
    const meter = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        received += chunk.length
        const now = performance.now()
        if (now - lastProgress >= 100) {
          emit('latex-engine-progress', { phase: 'download', received, total })
          lastProgress = now
        }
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
    emit('latex-engine-progress', { phase: 'download', received, total })
    await extractExecutable(archivePath, stagedPath, controller.signal)
    controller.signal.throwIfAborted()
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
