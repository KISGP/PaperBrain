import { pdfNameForArxiv } from '@shared/arxiv/domain'
// arXiv PDF 后台下载的前端发起模板：接管下载任务表生命周期（登记 → 下载 → 清除/标记失败）。
// 进度经全局 pdf-download-* 事件进 downloads store；toast / 列表刷新等差异化尾部由调用方在返回的
// Promise 上续接（resolve true = 下载成功，resolve false = 用户取消，reject = 失败且错误已写入任务表）。
import { useDownloads } from '@/features/papers/store/downloads'

/**
 * @description 发起某篇已入库论文的 arXiv PDF 后台下载并登记下载任务。
 * @param paperId 已入库论文 id。
 * @param arxivId 论文的 arXiv ID（决定下载 URL 与落盘文件名）。
 * @returns resolve true = 下载成功；resolve false = 用户取消；失败 reject（错误消息已写入任务表，供 UI 展示进度态）。
 */
export function startArxivPdfDownload(paperId: string, arxivId: string): Promise<boolean> {
  useDownloads.getState().start(paperId, pdfNameForArxiv(arxivId))
  return window.api.downloadPdf(paperId).then(
    (r) => {
      useDownloads.getState().clear(paperId)
      return !r?.cancelled
    },
    (e: unknown) => {
      useDownloads.getState().fail(paperId, String((e as Error)?.message || e))
      throw e
    },
  )
}
