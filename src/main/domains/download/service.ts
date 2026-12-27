/**
 * @description 每个文库独立管理 PDF 下载，流写入临时文件后由附件域校验并提交。
 */

import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { type DownloadDeps } from '@main/domains/download/types'
import { isStorageFrozen } from '@main/infra/freeze'
import { appFetch } from '@main/infra/proxy'
import { arxivIdFromUrl, pdfNameForArxiv, pdfUrl } from '@shared/arxiv/domain'
import { fmtBytes } from '@shared/lib/fmtBytes'
import { sanitizeFileBase } from '@shared/lib/sanitize'
import { APP_UA } from '@shared/lib/userAgent'
import { type PdfDownloadOutcome } from '@shared/types'
import log from 'electron-log/main'
import { createWriteStream, mkdirSync, rmSync } from 'fs-extra'

const dlLog = log.scope('download')

interface ActiveDownload {
  controller: AbortController
  completion: Promise<PdfDownloadOutcome>
}

/**
 * @description 将传输和文件写入错误转换为行内提示。
 * @param e fetch/流管线抛出的网络异常（含 code、response）或其他异常。
 */
function downloadError(e: unknown): string {
  const err = e as { code?: string, response?: { statusCode?: number }, message?: string } | null
  switch (err?.code) {
    case 'ENOTFOUND':
    case 'EAI_AGAIN':
      return '无法解析服务器地址，请检查网络'
    case 'ECONNREFUSED':
      return '服务器拒绝连接'
    case 'ECONNRESET':
      return '连接被重置'
    case 'ETIMEDOUT':
      return '连接超时'
    case 'EPROTO':
      return '安全连接握手失败'
    case 'ENOSPC':
      return '磁盘空间不足'
    case 'EACCES':
    case 'EPERM':
      return '没有文件写入权限或文件已被占用'
  }
  if (err?.response?.statusCode)
    return `服务器返回 HTTP ${err.response.statusCode}`
  return err?.message || '传输或文件写入失败'
}

/**
 * @description 管理当前文库的在途下载，直到流关闭和临时文件清理结束才释放论文占用。
 */
export class PdfDownloadService {
  private readonly active = new Map<string, ActiveDownload>()

  /**
   * @description 注入论文定位、附件提交与提取通知端口。
   */
  constructor(private readonly deps: DownloadDeps) {}

  /**
   * @description 发起下载。省略直链时从论文来源解析 arXiv 地址。
   * @param id 论文标识。
   * @param directUrl 网页入库提供的 PDF 直链。
   */
  async start(id: string, directUrl?: string): Promise<PdfDownloadOutcome> {
    if (isStorageFrozen())
      throw new Error('存储位置迁移中，暂时无法下载 PDF')
    if (this.active.has(id))
      return { error: '该论文已有下载任务进行中' }
    const paper = this.deps.papers.getPaper(id)
    if (!paper)
      throw new Error('论文不存在')
    let url: string
    let name: string
    if (directUrl === undefined) {
      const arxiv = paper.url && arxivIdFromUrl(paper.url)
      if (!arxiv)
        throw new Error('该论文链接不是 arXiv 页面，暂不下载 PDF')
      url = pdfUrl(arxiv)
      name = pdfNameForArxiv(arxiv)
    }
    else {
      if (!URL.canParse(directUrl))
        throw new Error('PDF 直链无效')
      const parsed = new URL(directUrl)
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')
        throw new Error('PDF 直链无效')
      url = parsed.href
      name = pdfNameForTitle(paper.title ?? '', url)
    }

    const controller = new AbortController()
    const completion = Promise.resolve().then(() => this.transfer(id, url, name, controller.signal))
    this.active.set(id, { controller, completion })
    try {
      return await completion
    }
    finally {
      this.active.delete(id)
    }
  }

  /**
   * @description 通知指定论文的下载停止，重复取消不影响其他论文。
   */
  cancel(id: string): void {
    this.active.get(id)?.controller.abort()
  }

  /**
   * @description 终止当前文库的全部下载，等待每个任务释放写入资源。
   */
  async cancelAll(): Promise<void> {
    const jobs = [
      ...this.active.values(),
    ]
    for (const job of jobs) job.controller.abort()
    await Promise.allSettled(jobs.map(job => job.completion))
  }

  /**
   * @description 流式接收并校验 PDF，在附件提交成功后广播完成并安排提取。
   */
  private async transfer(id: string, url: string, name: string, signal: AbortSignal): Promise<PdfDownloadOutcome> {
    const { attachments, emit } = this.deps
    let received = 0
    let total = 0
    let draft: string | undefined
    const started = performance.now()
    let lastEmit = started
    try {
      signal.throwIfAborted()
      const folder = attachments.folderFor(id)
      mkdirSync(folder, { recursive: true })
      const publish = attachments.preparePdfDownload(id, name)
      emit('pdf-download-progress', { paperId: id, received, total })
      const response = await appFetch(url, {
        method: 'GET',
        headers: { 'user-agent': APP_UA },
        signal,
      })
      if (signal.aborted || !response.ok) {
        await response.body?.cancel()
        signal.throwIfAborted()
        throw new Error(`HTTP ${response.status}`)
      }
      if (!response.body)
        throw new Error('响应无内容')
      total = Number(response.headers.get('content-length')) || 0
      const header = Buffer.alloc(5)
      const counter = new Transform({
        transform(chunk: Buffer, _enc, callback) {
          if (received < header.length) {
            chunk.copy(header, received, 0, header.length - received)
            if (received + chunk.length >= header.length && header.toString('latin1') !== '%PDF-') {
              callback(new Error('响应内容不是 PDF 文件（可能是网页或登录页）'))
              return
            }
          }
          received += chunk.length
          const now = performance.now()
          if (now - lastEmit >= 200) {
            lastEmit = now
            try {
              emit('pdf-download-progress', { paperId: id, received, total })
            }
            catch (error) {
              dlLog.warn(`下载进度广播失败：paper=${id}`, error)
            }
          }
          callback(null, chunk)
        },
      })
      const path = join(folder, `.paperbrain-download-${randomUUID()}.part`)
      const source = Readable.fromWeb(response.body)
      const output = createWriteStream(path, { flags: 'wx' })
      // 取消可能发生在异步打开文件期间，必须等文件描述符关闭后才能删除临时文件。
      const closed = new Promise<void>((resolve) => {
        output.once('close', resolve)
      })
      output.once('open', () => {
        draft = path
      })
      try {
        await pipeline(source, counter, output, { signal })
      }
      finally {
        output.destroy()
        await closed
      }
      signal.throwIfAborted()
      if (received < header.length)
        throw new Error('PDF 文件头不完整')
      publish(path)
    }
    catch (error) {
      const elapsed = Math.round(performance.now() - started)
      if (signal.aborted) {
        dlLog.info(`下载取消：paper=${id} received=${received}B 耗时=${elapsed}ms`)
        return { cancelled: true }
      }
      dlLog.error(`下载失败：paper=${id} received=${received}/${total}B 耗时=${elapsed}ms`, error)
      const size = total > 0
        ? `（已收 ${fmtBytes(received)}/${fmtBytes(total)}）`
        : ''
      throw new Error(`下载失败：${downloadError(error)}${size}`)
    }
    finally {
      if (draft) {
        try {
          rmSync(draft, { force: true })
        }
        catch (error) {
          dlLog.warn(`清理下载临时文件失败：${draft}`, error)
        }
      }
    }
    // 附件已提交，后续通知失败不能让调用方误判为下载失败。
    try {
      emit('pdf-download-done', { paperId: id, file: name, size: received })
    }
    catch (error) {
      dlLog.warn(`下载完成广播失败：paper=${id}`, error)
    }
    try {
      this.deps.onAttachmentsChanged(id)
    }
    catch (error) {
      dlLog.error(`下载后安排提取失败：paper=${id}`, error)
    }
    return { ok: true, file: name, size: received }
  }
}

/**
 * @description 从 URL 路径提取附件文件名（标题为空时的兜底）：末段解码去参数、非法字符替换，
 *  统一补 .pdf；无可用末段回落 paper.pdf。
 */
function pdfNameFromUrl(url: string): string {
  let base = ''
  try {
    base = decodeURIComponent(new URL(url).pathname.split('/').filter(Boolean).pop() ?? '')
  }
  catch {
    base = ''
  }
  base = sanitizeFileBase(base)
  if (!base)
    base = 'paper.pdf'
  if (!/\.pdf$/i.test(base))
    base += '.pdf'
  return base
}

/**
 * @description 由论文标题生成 PDF 附件文件名：非法字符替换为空格、空白折叠、去首尾空白与结尾点号，
 *  按码点截断至 120 字符，统一补 .pdf；标题为空时回退 URL 末段。
 * @param title 论文标题。
 * @param url PDF 直链（标题为空时取其末段兜底）。
 * @returns 落盘附件文件名。
 */
function pdfNameForTitle(title: string, url: string): string {
  const base = Array.from(
    sanitizeFileBase(title, { replacement: ' ', collapseWhitespace: true }),
  )
    .slice(0, 120)
    .join('')
    .replace(/[. ]+$/, '')
  if (!base)
    return pdfNameFromUrl(url)
  return /\.pdf$/i.test(base)
    ? base
    : `${base}.pdf`
}
