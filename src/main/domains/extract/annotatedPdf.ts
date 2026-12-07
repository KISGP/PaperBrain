import { existsSync, mkdtempSync, renameSync, rmdirSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { type AttachmentFiles } from '@main/domains/extract/attachmentFiles'
import { type DetectPool } from '@main/domains/extract/detectPool'
import { installedLayoutFile } from '@main/domains/extract/modelAssets'
import { type AnnotatedPdfRequest, type AnnotatedPdfResult } from '@main/domains/extract/pipeline/annotatedPdfMessages'
import { type Core, type Emitter } from '@main/infra/core'
import { attachmentPath } from '@main/infra/paths'
import { utilityProcess } from 'electron'
import log from 'electron-log/main'

const genLog = log.scope('annotated-pdf')
const generating = new Set<string>()
let queue = Promise.resolve()
let stopActive: (() => void) | undefined
let stopping = false

/**
 * @description 标注 PDF 生成依赖。
 */
export interface AnnotatedPdfDeps {
  core: Core
  detectPool: DetectPool
  emit: Emitter
  files: AttachmentFiles
}

/**
 * @description 校验附件并加入串行标注队列。
 * @remarks 同一附件在等待或生成期间拒绝重复触发。
 */
export function generateAnnotatedPdf(deps: AnnotatedPdfDeps, paperId: string, attachmentId: string): void {
  if (stopping)
    throw new Error('标注 PDF 导出正在关闭')
  if (generating.has(attachmentId))
    throw new Error('该附件的标注 PDF 正在生成中')
  const att = deps.files.getAttachment(attachmentId)
  if (!att || att.item_id !== paperId)
    throw new Error('附件不存在')
  if (String(att.ext).toLowerCase() !== 'pdf')
    throw new Error('仅支持 PDF 附件生成标注')

  const modelPath = installedLayoutFile(deps.core)
  const fileName = String(att.file_name)
  generating.add(attachmentId)
  queue = queue
    .then(async () => {
      if (!stopping)
        await run(deps, paperId, attachmentId, fileName, modelPath)
    })
    .catch((error: unknown) => {
      const message = error instanceof Error
        ? error.message
        : String(error)
      genLog.error(`标注 PDF 生成失败 ${paperId} :: ${fileName}: ${message}`)
      if (!stopping) {
        deps.emit('layout-pdf-failed', {
          paperId,
          attachmentId,
          fileName,
          error: message,
        })
      }
    })
    .finally(() => { generating.delete(attachmentId) })
}

/**
 * @description 停止派发并等待导出进程及暂存文件回收。
 */
export function stopAnnotatedPdfExports(): Promise<void> {
  stopping = true
  stopActive?.()
  return queue
}

/**
 * @description 协调导出进程、发布成品与附件登记。
 */
async function run(
  deps: AnnotatedPdfDeps,
  paperId: string,
  attachmentId: string,
  fileName: string,
  modelPath: string | null,
): Promise<void> {
  const pdfPath = attachmentPath(deps.core, paperId, fileName)
  if (!existsSync(pdfPath))
    throw new Error('PDF 文件不存在')
  const outName = `${fileName.replace(/\.pdf$/i, '')}.layout.pdf`
  const outputPath = attachmentPath(deps.core, paperId, outName)
  const stagingDir = mkdtempSync(join(dirname(outputPath), '.layout-'))
  const stagingPath = join(stagingDir, 'output.pdf')
  try {
    const pageCount = await runWorker(deps, pdfPath, stagingPath, attachmentId, modelPath)
    if (stopping)
      return
    const source = deps.files.getAttachment(attachmentId)
    if (source?.item_id !== paperId || source.file_name !== fileName || !existsSync(pdfPath))
      throw new Error('源 PDF 附件已更改')
    publish(deps.files, paperId, outName, outputPath, stagingPath)
    genLog.info(`标注 PDF 生成完成 ${paperId} :: ${outName}（${pageCount} 页）`)
    deps.emit('layout-pdf-ready', { paperId, attachmentId, fileName: outName })
  }
  finally {
    try {
      rmSync(stagingPath, { force: true })
      rmdirSync(stagingDir)
    }
    catch (error) {
      genLog.warn(`标注 PDF 暂存清理失败 ${stagingDir}: ${String(error)}`)
    }
  }
}

/**
 * @description 发布完整副本并保证新增附件登记失败时可恢复文件。
 */
function publish(files: AttachmentFiles, paperId: string, outName: string, outputPath: string, stagingPath: string): void {
  if (files.getAttachmentByItem(paperId, outName)) {
    renameSync(stagingPath, outputPath)
    return
  }

  const backup = existsSync(outputPath)
    ? join(dirname(stagingPath), 'previous.pdf')
    : null
  if (backup)
    renameSync(outputPath, backup)
  let published = false
  try {
    renameSync(stagingPath, outputPath)
    published = true
    files.insertAttachment(paperId, 'pdf', outName, { isMain: false })
  }
  catch (error) {
    try {
      if (backup)
        renameSync(backup, outputPath)
      else if (published)
        rmSync(outputPath)
    }
    catch (rollbackError) {
      genLog.error(`恢复标注 PDF 失败 ${outputPath}: ${String(rollbackError)}`)
    }
    throw error
  }
  if (backup) {
    try {
      rmSync(backup)
    }
    catch (error) {
      genLog.warn(`标注 PDF 备份清理失败 ${backup}: ${String(error)}`)
    }
  }
}

/**
 * @description 将单页检测结果发送给导出进程，并在进程退出后结算任务。
 */
function runWorker(
  deps: AnnotatedPdfDeps,
  pdfPath: string,
  stagingPath: string,
  attachmentId: string,
  modelPath: string | null,
): Promise<number> {
  return new Promise((resolve, reject) => {
    const child = utilityProcess.fork(join(__dirname, 'annotatedPdfWorker.js'), [], {
      serviceName: 'annotated-pdf-worker',
    })
    let result: number | Error | undefined
    const finish = (value: number | Error) => {
      if (result !== undefined)
        return
      result = value
      child.kill()
    }
    const send = (message: AnnotatedPdfRequest) => child.postMessage(message)
    stopActive = () => finish(new Error('标注 PDF 导出已停止'))
    child.once('error', (type, location) => {
      result ??= new Error(`标注 PDF 进程错误 ${type}: ${location}`)
    })
    child.once('exit', (code) => {
      stopActive = undefined
      if (typeof result === 'number')
        resolve(result)
      else
        reject(result ?? new Error(`标注 PDF 进程异常退出（code=${code}）`))
      // 进程可在检测请求兑现前退出。
      result ??= new Error('标注 PDF 进程已退出')
    })
    child.on('message', (message: AnnotatedPdfResult) => {
      if (result !== undefined)
        return
      if (message.type === 'done') {
        finish(message.pageCount)
      }
      else if (message.type === 'failed') {
        finish(new Error(message.error))
      }
      else {
        const { page } = message
        void Promise.resolve()
          .then(() => deps.detectPool.request({
            pdfPath,
            page,
            attachmentId,
            modelPath,
          }, 50))
          .then((boxes) => {
            if (result === undefined)
              send({ type: 'boxes', page, boxes })
          })
          .catch((error: unknown) => finish(error instanceof Error
            ? error
            : new Error(String(error))))
      }
    })
    try {
      send({ type: 'start', pdfPath, stagingPath })
    }
    catch (error) {
      finish(error instanceof Error
        ? error
        : new Error(String(error)))
    }
  })
}
