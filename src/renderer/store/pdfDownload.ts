/**
 * @description PDF 后台下载唯一发起入口：接管任务表生命周期（登记 → 下载 → 清除/标记失败），三态结局统一
 * 调用方的成功/取消/失败尾巴；进度经全局 pdf-download-* 事件进 downloads store。
 */

import { pdfTaskId, useDownloads } from '@renderer/store/downloads'
import { pdfNameForArxiv } from '@shared/arxiv/domain'

/**
 * @description PDF 后台下载目标：arXiv 条目由主进程推导直链，其余按 URL 直链下载。
 */
export interface PdfDownloadTarget {
  /** 已入库论文 id。 */
  paperId: string
  /** arXiv ID：给出时经 downloadPdf 由主进程推导直链与落盘文件名。 */
  arxivId?: string
  /** PDF 直链：arxivId 缺省时必填。 */
  url?: string
  /** 任务表展示名（url 分支；缺省取直链末段）。 */
  name?: string
}

/**
 * @description 下载结局三态：成功 / 用户取消 / 失败（带原始错误消息，任务表已写入失败态）。
 */
export type PdfDownloadResult
  = | { status: 'done' }
    | { status: 'cancelled' }
    | { status: 'failed', message: string }

/**
 * @description 直链下载的任务表展示名：URL 路径末段解码；无可用末段返回空串。
 */
function urlFileName(url: string): string {
  try {
    return decodeURIComponent(new URL(url).pathname.split('/').filter(Boolean).pop() ?? '')
  }
  catch {
    return ''
  }
}

/**
 * @description 发起某篇已入库论文的 PDF 后台下载并登记下载任务。
 * @param target 论文 id 与下载目标（arXiv ID 或直链）。
 * @returns 三态结局；不抛错（失败消息随返回值携带，任务表已写入失败态供进度行展示）。
 * @remarks 同论文任务行在途（downloading/cancelling）时直接返回 failed，不发起 IPC；失败态放行保留重试语义。
 *          主进程侧业务错误（如在途冲突）同样以 failed 返回，调用方不得按成功续接。
 */
export async function startPdfDownload(target: PdfDownloadTarget): Promise<PdfDownloadResult> {
  const { paperId, arxivId, url } = target
  // 在途预检：重复触发（跨组件/agent×手动并发）不覆写任务行清零进度；失败态放行保留重试语义
  const existing = useDownloads.getState().tasks[pdfTaskId(paperId)]
  if (existing && (existing.status === 'downloading' || existing.status === 'cancelling'))
    return { status: 'failed', message: '该论文已有下载任务进行中' }
  const name = arxivId
    ? pdfNameForArxiv(arxivId)
    : target.name || urlFileName(url ?? '') || 'PDF'
  useDownloads.getState().start(paperId, name)
  try {
    const r = arxivId
      ? await window.api.downloadPdf(paperId)
      : await window.api.downloadPdfFromUrl(paperId, url ?? '')
    if ('cancelled' in r) {
      useDownloads.getState().finishPdf(paperId, true)
      return { status: 'cancelled' }
    }
    if ('error' in r) {
      const message = r.error
      useDownloads.getState().fail(target, message)
      return { status: 'failed', message }
    }
    useDownloads.getState().finishPdf(paperId, false)
    return { status: 'done' }
  }
  catch (e) {
    const message = String((e as Error)?.message || e)
    useDownloads.getState().fail(target, message)
    return { status: 'failed', message }
  }
}
