import type { Core, Emitter } from '@main/infra/core'
import type { ExtractModelDownload, ExtractModelDownloadEvent, ExtractModelId, ExtractModelsStatus } from '@shared/extractModels'
import { constants, createWriteStream, lstatSync, readFileSync, renameSync, rmSync, statSync } from 'node:fs'
import { access, mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
import { isAbsolute, join, resolve } from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { getSettings, saveSettings } from '@main/domains/settings'
import { isStorageFrozen } from '@main/infra/freeze'
import { appFetch } from '@main/infra/proxy'
import {
  EXTRACT_MODEL_LABELS,

} from '@shared/extractModels'
import { LAYOUT_MODEL } from '@shared/lib/layoutModel'
import { app } from 'electron'
import log from 'electron-log/main'

const modelLog = log.scope('extract-models')

/**
 * @description FormulaNet 工作进程所需的本地资源名。
 */
const FORMULA_FILES = {
  configPath: 'config.json',
  generationConfigPath: 'generation_config.json',
  tokenizerPath: 'tokenizer.json',
  tokenizerConfigPath: 'tokenizer_config.json',
  encoderPath: 'encoder_model.onnx',
  decoderPath: 'decoder_model.onnx',
  decoderWithPastPath: 'decoder_with_past_model.onnx',
} as const

/**
 * @description 模型组内资源，权重字节数用于校验与统计进度。
 */
interface ModelFile { name: string, remoteName?: string, bytes?: number }

/**
 * @description 官方固定版本及其推理资源清单。
 */
const MODELS = {
  layout: {
    repository: 'PaddlePaddle/PP-DocLayoutV3_onnx',
    revision: '19622e1a9241f44f24a9cfd9b8d420c3645e78f3',
    directory: 'PP-DocLayoutV3',
    files: [
      { name: LAYOUT_MODEL.file, remoteName: 'inference.onnx', bytes: 130502049 },
    ],
  },
  formula: {
    repository: 'alephpi/FormulaNet',
    revision: 'aa148749b6df0f29f3b1d7923e1bc5351eca39ab',
    directory: 'texo-formulanet',
    prefix: 'onnx/',
    files: [
      { name: FORMULA_FILES.configPath },
      { name: FORMULA_FILES.generationConfigPath },
      { name: FORMULA_FILES.tokenizerPath },
      { name: FORMULA_FILES.tokenizerConfigPath },
      { name: FORMULA_FILES.encoderPath, bytes: 54168533 },
      { name: FORMULA_FILES.decoderPath, bytes: 25872372 },
      { name: FORMULA_FILES.decoderWithPastPath, bytes: 20337816 },
    ],
  },
} satisfies Record<ExtractModelId, {
  repository: string
  revision: string
  directory: string
  prefix?: string
  files: ModelFile[]
}>

/**
 * @description 已就绪模型的路径快照，供单次任务持有。
 */
export type ExtractModelPaths = Record<ExtractModelId, string | null>

/**
 * @description 当前下载及其清理完成信号。
 */
interface DownloadTask {
  controller: AbortController
  progress: ExtractModelDownload
  completion: Promise<{ cancelled: boolean }>
}

const downloads = new Map<ExtractModelId, DownloadTask>()
const DOWNLOAD_EVENT = 'extract-model-download'
const MAX_CONFIG_BYTES = 1024 * 1024

/**
 * @description 读取已启用的本机模型目录，未配置时返回空值。
 */
function configuredDirectory(core: Core): string | null {
  const value = getSettings(core).extractModelsDir
  if (value == null || value === '')
    return null
  if (typeof value === 'string' && isAbsolute(value))
    return resolve(value)
  modelLog.warn('本机模型目录设置无效')
  return null
}

/**
 * @description 返回默认模型目录路径，供设置展示和手动下载使用。
 */
function defaultDirectory(): string {
  return join(app.getPath('userData'), 'models')
}

/**
 * @description 解析模型组的固定版本目录。
 */
function modelDirectory(root: string, id: ExtractModelId): string {
  const model = MODELS[id]
  return join(root, `${model.directory}-${model.revision.slice(0, 8)}`)
}

/**
 * @description 检查模型组资源是否齐全，权重须符合发布版本的文件大小。
 */
function isInstalled(directory: string, id: ExtractModelId): boolean {
  const files: ModelFile[] = MODELS[id].files
  try {
    return files.every((file) => {
      const path = join(directory, file.name)
      const stat = statSync(path, { throwIfNoEntry: false })
      if (!stat?.isFile())
        return false
      if (file.bytes)
        return stat.size === file.bytes
      if (stat.size === 0 || stat.size > MAX_CONFIG_BYTES)
        return false
      parseConfig(readFileSync(path, 'utf8'), file.name)
      return true
    })
  }
  catch (error) {
    modelLog.warn(`读取模型目录失败：${directory}`, error)
    return false
  }
}

/**
 * @description 从已启用的目录读取单组模型路径，未就绪时返回空值。
 */
export function installedModel(core: Core, id: ExtractModelId): string | null {
  return installedIn(configuredDirectory(core), id)
}

/**
 * @description 返回指定根目录下已就绪的单组模型路径。
 */
function installedIn(root: string | null, id: ExtractModelId): string | null {
  if (!root)
    return null
  const directory = modelDirectory(root, id)
  return isInstalled(directory, id)
    ? directory
    : null
}

/**
 * @description 从同一个已启用目录读取两组就绪的模型路径。
 */
export function installedModels(core: Core): ExtractModelPaths {
  const root = configuredDirectory(core)
  return {
    layout: installedIn(root, 'layout'),
    formula: installedIn(root, 'formula'),
  }
}

/**
 * @description 将版面模型目录转换为检测工作进程使用的权重路径。
 */
export function layoutModelFile(directory: string | null): string | null {
  return directory
    ? join(directory, LAYOUT_MODEL.file)
    : null
}

/**
 * @description 返回当前可用于补检的版面模型权重路径。
 */
export function installedLayoutFile(core: Core): string | null {
  return layoutModelFile(installedModel(core, 'layout'))
}

/**
 * @description 构造公式工作进程的权重及配置路径。
 */
export function formulaModelFiles(directory: string): Record<string, string> {
  return Object.fromEntries(Object.entries(FORMULA_FILES).map(([key, name]) => [
    key,
    join(directory, name),
  ]))
}

/**
 * @description 格式化缺少模型时的功能入口提示。
 */
export function missingModelsError(ids: ExtractModelId[]): Error {
  return new Error(`请在「设置 → 检测与提取 → 模型下载」下载${ids.map(id => EXTRACT_MODEL_LABELS[id]).join('和')}`)
}

/**
 * @description 校验操作所需的模型组，并列出所有缺少的组。
 */
export function requireModels(core: Core, ...ids: ExtractModelId[]): void {
  const root = configuredDirectory(core)
  const missing = ids.filter(id => !installedIn(root, id))
  if (missing.length)
    throw missingModelsError(missing)
}

/**
 * @description 返回模型组的权重总大小。
 */
function totalBytes(id: ExtractModelId): number {
  const files: ModelFile[] = MODELS[id].files
  return files.reduce((total, file) => total + (file.bytes ?? 0), 0)
}

/**
 * @description 查询设置页状态，默认占位目录不触发磁盘探测。
 */
export function getModelStatus(core: Core): ExtractModelsStatus {
  const root = configuredDirectory(core)
  const status = (id: ExtractModelId) => ({
    installed: installedIn(root, id) !== null,
    total: totalBytes(id),
    download: downloads.get(id)?.progress ?? null,
  })
  return {
    directory: root ?? defaultDirectory(),
    configured: root !== null,
    models: {
      layout: status('layout'),
      formula: status('formula'),
    },
  }
}

/**
 * @description 下载期间阻止修改模型目录。
 */
export function assertModelDirectoryUnlocked(): void {
  if (isStorageFrozen())
    throw new Error('存储位置迁移中，暂时无法更换模型目录')
  if (downloads.size)
    throw new Error('请等待模型下载完成，或取消下载后再更换目录')
}

/**
 * @description 保存系统目录选择器选中的有效目录。
 */
export function setModelDirectory(core: Core, directory: string): void {
  assertModelDirectoryUnlocked()
  if (!isAbsolute(directory) || !statSync(directory, { throwIfNoEntry: false })?.isDirectory()) {
    throw new Error('请选择有效的模型目录')
  }
  saveSettings(core, {
    extractModelsDir: resolve(directory),
  })
}

/**
 * @description 校验模型配置可解析为 JSON 对象。
 */
function parseConfig(text: string, fileName: string): void {
  try {
    const config: unknown = JSON.parse(text)
    if (config && typeof config === 'object' && !Array.isArray(config))
      return
  }
  catch (cause) {
    throw new Error(`${fileName} 不是有效的模型配置`, { cause })
  }
  throw new Error(`${fileName} 不是有效的模型配置`)
}

/**
 * @description 流式下载单个资源，限制资源大小并解析配置文件。
 */
async function downloadFile(
  id: ExtractModelId,
  file: ModelFile,
  target: string,
  signal: AbortSignal,
  report: (bytes: number) => void,
): Promise<void> {
  const model = MODELS[id]
  const prefix = 'prefix' in model
    ? model.prefix
    : ''
  const url = `https://huggingface.co/${model.repository}/resolve/${model.revision}/${prefix}${file.remoteName ?? file.name}`
  const response = await appFetch(url, { signal })
  if (!response.ok || !response.body)
    throw new Error(`${file.name} 下载失败（HTTP ${response.status}）`)
  let bytes = 0
  const meter = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      bytes += chunk.length
      if (bytes > (file.bytes ?? MAX_CONFIG_BYTES)) {
        callback(new Error(`${file.name} 文件大小超出预期`))
        return
      }
      if (file.bytes)
        report(chunk.length)
      callback(null, chunk)
    },
  })
  await pipeline(
    Readable.fromWeb(response.body as import('node:stream/web').ReadableStream<Uint8Array>),
    meter,
    createWriteStream(target, { flags: 'wx' }),
    { signal },
  )
  if (file.bytes) {
    if (bytes !== file.bytes)
      throw new Error(`${file.name} 下载不完整`)
  }
  else {
    parseConfig(await readFile(target, 'utf8'), file.name)
  }
}

/**
 * @description 发布完整模型。替换不完整目录时保留回滚备份，发布成功后清理。
 */
function publishModel(staged: string, target: string, backup: string, id: ExtractModelId): void {
  if (isInstalled(target, id))
    return
  const replaced = lstatSync(target, { throwIfNoEntry: false }) !== undefined
  if (replaced)
    renameSync(target, backup)
  try {
    renameSync(staged, target)
  }
  catch (error) {
    if (replaced) {
      try {
        renameSync(backup, target)
      }
      catch (restoreError) {
        modelLog.error(`恢复模型目录失败，备份位于 ${backup}`, restoreError)
      }
    }
    throw error
  }
  if (replaced) {
    try {
      rmSync(backup, { recursive: true, force: true })
    }
    catch (error) {
      modelLog.warn(`清理模型备份目录失败：${backup}`, error)
    }
  }
}

/**
 * @description 下载指定模型组，成功后启用默认目录并刷新提取任务。
 */
export function startModelDownload(
  core: Core,
  id: ExtractModelId,
  emit: Emitter,
  onReady: () => void,
): Promise<{ cancelled: boolean }> {
  if (isStorageFrozen())
    throw new Error('存储位置迁移中，暂时无法下载模型')
  const existing = downloads.get(id)
  if (existing)
    return existing.completion
  const root = configuredDirectory(core) ?? defaultDirectory()
  const controller = new AbortController()
  const { signal } = controller
  const progress = {
    received: 0,
    total: totalBytes(id),
  }
  const notify = (download: ExtractModelDownload | null, error?: string): void => {
    const payload: ExtractModelDownloadEvent = { id, download, error }
    emit(DOWNLOAD_EVENT, payload)
  }
  const completion = Promise.resolve().then(async () => {
    let staging: string | undefined
    let failure: string | undefined
    try {
      notify({ ...progress })
      signal.throwIfAborted()
      const target = modelDirectory(root, id)
      if (!isInstalled(target, id)) {
        await mkdir(root, { recursive: true })
        await access(root, constants.W_OK)
        staging = await mkdtemp(join(root, `.${id}-download-`))
        let lastReport = 0
        const files: ModelFile[] = MODELS[id].files
        for (const file of files) {
          await downloadFile(id, file, join(staging, file.name), signal, (bytes) => {
            progress.received += bytes
            const now = Date.now()
            if (now - lastReport >= 125 || progress.received === progress.total) {
              lastReport = now
              notify({ ...progress })
            }
          })
        }
        signal.throwIfAborted()
        if (isStorageFrozen())
          throw new Error('存储位置迁移中，模型下载已停止')
        publishModel(staging, target, `${staging}-previous`, id)
      }
      if (!configuredDirectory(core))
        saveSettings(core, { extractModelsDir: root })
      onReady()
      return { cancelled: false }
    }
    catch (error) {
      if (signal.aborted)
        return { cancelled: true }
      failure = error instanceof Error
        ? error.message
        : String(error)
      modelLog.error(`${EXTRACT_MODEL_LABELS[id]}下载失败`, error)
      throw error
    }
    finally {
      if (staging) {
        try {
          await rm(staging, { recursive: true, force: true })
        }
        catch (error) {
          modelLog.warn(`清理模型下载目录失败：${staging}`, error)
        }
      }
      downloads.delete(id)
      notify(null, failure)
    }
  })
  downloads.set(id, { controller, progress, completion })
  return completion
}

/**
 * @description 中止指定模型的下载。
 */
export function cancelModelDownload(id: ExtractModelId): void {
  downloads.get(id)?.controller.abort()
}

/**
 * @description 应用退出前取消并等待所有模型下载清理临时文件。
 */
export async function stopModelDownloads(): Promise<void> {
  const tasks = [
    ...downloads.values(),
  ]
  for (const task of tasks) task.controller.abort()
  await Promise.allSettled(tasks.map(task => task.completion))
}
