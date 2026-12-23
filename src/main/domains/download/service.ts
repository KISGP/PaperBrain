/**
 * @description PDF 流式下载：arXiv 定向与网页直链共用一条落盘体，下载完成后经附件端口替换登记行。
 * 不变量：先写 .part 临时文件，成功（可选 %PDF- 魔数校验）后改名覆盖正式文件，再换登记行。
 */

import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { type DownloadDeps } from '@main/domains/download/types'
import { type Json } from '@main/infra/db/client'
import { appFetch } from '@main/infra/proxy'
import { arxivIdFromUrl, pdfNameForArxiv, pdfUrl } from '@shared/arxiv/domain'
import { fmtBytes } from '@shared/lib/fmtBytes'
import { sanitizeFileBase } from '@shared/lib/sanitize'
import { APP_UA } from '@shared/lib/userAgent'
import log from 'electron-log/main'
import {
  closeSync,
  createWriteStream,
  mkdirSync,
  openSync,
  readSync,
  rmSync,
} from 'fs-extra'

const dlLog = log.scope('download')

/**
 * @description 进行中的 PDF 下载：paperId → 中止控制器（cancelDownload 用；任务结束即摘除）。
 */
const activeDownloads = new Map<string, AbortController>()

/**
 * @description 网络错误 → 行内中文提示
 * @param e fetch/流管线抛出的网络异常（含 code、response）或其他异常。
 */
function humanizeNetError(e: unknown): string {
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
    case 'ABORT_ERR':
      return '已取消'
  }
  if (err?.response?.statusCode)
    return `服务器返回 HTTP ${err.response.statusCode}`
  return err?.message
    ? `网络错误：${err.message}`
    : '网络错误'
}

/**
 * @description 判断异常是否为取消（AbortController 触发的 abort）。
 */
function isAbortError(e: unknown): boolean {
  const err = e as { name?: string, code?: string } | null
  return err?.name === 'AbortError' || err?.code === 'ABORT_ERR'
}

/**
 * @description 取消一篇论文进行中的 PDF 下载：触发中止后下载侧自行清理并返回取消态。
 * @remarks 任务不存在（已完成/未开始/已取消）为 no-op，仍返回 ok。
 */
export function cancelDownload(id: string): Json {
  activeDownloads.get(id)?.abort()
  return { ok: true }
}

/**
 * @description 取消全部进行中的 PDF 下载（存储迁移冻结前调用）；各下载自行清理并回报取消态。
 */
export function cancelAllDownloads(): void {
  for (const c of activeDownloads.values()) c.abort()
  activeDownloads.clear()
}

/**
 * @description PDF 流式下载公共体：先落 .part 临时文件，成功（可选 %PDF- 魔数校验）后覆盖正式
 *  文件再换登记行。两个入口（arXiv 定向 / 网页直链）共用此体。
 * @param deps 下载依赖：事件广播、论文定位与附件落点。
 * @param id 论文 id。
 * @param url 下载地址（调用方完成 http(s) 校验）。
 * @param fname 目标附件文件名（已归一）。
 * @param opts.logLabel 日志前缀（「下载」/「直链下载」）。
 * @param opts.magicCheck true 时校验文件头 %PDF-（直链常实为 HTML 落地页）。
 * @returns ok+file+size；取消走 { cancelled: true }。
 * @remarks 无任何超时配置——慢速传输不被自动中断，卡死与不响应靠手动取消兜底；
 *  取消走正常返回不算错误。提交点在 DB——下载或覆盖失败时旧文件与旧行原样保留
 * （旧文件被阅读窗锁定会覆盖失败，重试即可）；换行失败时行与文件仍同名自洽，残留交启动修复。
 */
async function downloadPdfToAttachment(
  deps: DownloadDeps,
  id: string,
  url: string,
  fname: string,
  opts: { logLabel: string, magicCheck: boolean },
): Promise<Json> {
  const { emit } = deps
  // 同一论文同时只允许一个在途下载：二次触发直接拒绝，防 controller 被覆盖（旧任务不可取消）
  // 与并发写同一 .part/正式文件互相踩踏
  if (activeDownloads.has(id))
    return { error: '该论文已有下载任务进行中' }
  const folder = deps.attachments.folderFor(id)
  mkdirSync(folder, { recursive: true })
  const publish = deps.attachments.preparePdfDownload(id, fname)
  const tmpDest = join(folder, `.paperbrain-download-${randomUUID()}.part`)

  const controller = new AbortController()
  activeDownloads.set(id, controller)
  const startMs = Date.now()

  let total = 0
  let received = 0
  let lastEmit = performance.now()
  emit('pdf-download-progress', { paperId: id, received: 0, total })

  const ws = createWriteStream(tmpDest, { flags: 'wx' })
  /** 清理写流与 .part 并摘除活动任务（正常完成/失败/取消共用） */
  const cleanup = (): void => {
    try {
      ws.destroy()
    }
    catch {
      /* ignore */
    }
    try {
      rmSync(tmpDest, { force: true })
    }
    catch {
      /* ignore */
    }
    activeDownloads.delete(id)
  }

  try {
    // 经应用代理出口拉流，按块累计字节并限频广播进度；HTTP 非 2xx 抛错。
    const res = await appFetch(url, {
      method: 'GET',
      headers: { 'user-agent': APP_UA },
      signal: controller.signal,
    })
    if (!res.ok)
      throw new Error(`HTTP ${res.status}`)
    if (!res.body)
      throw new Error('响应无内容')
    total = Number(res.headers.get('content-length') ?? 0) || 0
    const counter = new Transform({
      transform(chunk, _enc, cb) {
        received += (chunk as Buffer).length
        const now = performance.now()
        if (now - lastEmit >= 200) {
          lastEmit = now
          emit('pdf-download-progress', { paperId: id, received, total })
        }
        cb(null, chunk)
      },
    })
    await pipeline(Readable.fromWeb(res.body), counter, ws)
  }
  catch (e) {
    cleanup()
    if (isAbortError(e) || controller.signal.aborted) {
      dlLog.info(`${opts.logLabel}已取消: paper=${id} received=${received}B 耗时=${((Date.now() - startMs) / 1000).toFixed(1)}s`)
      emit('pdf-download-cancelled', { paperId: id })
      return { cancelled: true }
    }
    const sec = ((Date.now() - startMs) / 1000).toFixed(1)
    dlLog.error(
      `${opts.logLabel}失败: paper=${id} code=${(e as { code?: string })?.code ?? '?'} url=${url} `
      + `received=${received}/${total}B 耗时=${sec}s: ${String((e as Error)?.message ?? e)}`,
    )
    const withSize = total > 0
      ? `（已收 ${fmtBytes(received)}/${fmtBytes(total)}）`
      : ''
    const msg = `下载失败：${humanizeNetError(e)}${withSize}`
    emit('pdf-download-error', { paperId: id, error: msg })
    throw new Error(msg)
  }
  // 取消与完成的竞态：流恰好提前 end 时按取消处理，不落半截文件
  if (controller.signal.aborted) {
    cleanup()
    emit('pdf-download-cancelled', { paperId: id })
    return { cancelled: true }
  }
  if (opts.magicCheck) {
    // 内容校验：直链常实为 HTML 落地页，非 %PDF- 文件一律作废（不留半成品）
    let head = ''
    try {
      const fd = openSync(tmpDest, 'r')
      try {
        const buf = Buffer.alloc(5)
        readSync(fd, buf, 0, 5, 0)
        head = buf.toString('latin1')
      }
      finally {
        closeSync(fd)
      }
    }
    catch {
      head = ''
    }
    if (head !== '%PDF-') {
      cleanup()
      const msg = '下载失败：直链内容不是 PDF 文件（可能是网页或登录页）'
      dlLog.error(`直链内容非 PDF: paper=${id} url=${url}`)
      emit('pdf-download-error', { paperId: id, error: msg })
      throw new Error(msg)
    }
  }
  try {
    publish(tmpDest)
    rmSync(tmpDest, { force: true })
  }
  catch (e) {
    cleanup()
    const msg = `下载失败：文件落盘失败（${(e as Error).message}）`
    emit('pdf-download-error', { paperId: id, error: msg })
    throw new Error(msg)
  }
  activeDownloads.delete(id)
  emit('pdf-download-done', { paperId: id, file: fname, size: received })
  return { ok: true, file: fname, size: received }
}

/**
 * @description arXiv PDF 流式下载：从论文 URL 提取 arXiv 定位信息，构造直链下载并登记附件行。
 * @param deps 下载依赖：事件广播、论文定位与附件落点。
 * @param id 论文 id。
 * @returns 下载结果；已有在途任务返回 error，取消返回 cancelled。
 */
export async function downloadPdf(deps: DownloadDeps, id: string): Promise<Json> {
  const paper = deps.papers.getPaper(id)
  if (!paper)
    throw new Error('论文不存在')
  const arxiv = typeof paper.url === 'string'
    ? arxivIdFromUrl(paper.url)
    : null
  if (!arxiv)
    throw new Error('该论文链接不是 arXiv 页面，暂不下载 PDF')
  return downloadPdfToAttachment(deps, id, pdfUrl(arxiv), pdfNameForArxiv(arxiv), {
    logLabel: '下载',
    magicCheck: false,
  })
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

/**
 * @description 按直链下载 PDF（网页入库自动下载用）：url 按不可信输入处理（仅放行 http(s)），
 *  内容须为 PDF（魔数校验）；附件名取论文标题，标题为空回退 URL 末段。
 * @param deps 下载依赖：事件广播、论文定位与附件落点。
 * @param id 论文 id。
 * @param url PDF 直链。
 * @returns 下载结果；已有在途任务返回 error，取消返回 cancelled。
 */
export async function downloadPdfFromUrl(
  deps: DownloadDeps,
  id: string,
  url: string,
): Promise<Json> {
  const paper = deps.papers.getPaper(id)
  if (!paper)
    throw new Error('论文不存在')
  let parsed: URL
  try {
    parsed = new URL(url)
  }
  catch {
    throw new Error('PDF 直链无效')
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')
    throw new Error('PDF 直链无效')
  const title = typeof paper.title === 'string'
    ? paper.title
    : ''
  return downloadPdfToAttachment(deps, id, String(parsed), pdfNameForTitle(title, String(parsed)), {
    logLabel: '直链下载',
    magicCheck: true,
  })
}
