/**
 * @description translatorServer 域命令：网页入库元数据抓取。
 */

import type { Cmd } from '@main/app/backend'
import { mapZoteroItem } from '@main/domains/zotero/translatorServer/map'
import { fetchOpenReviewMetadata, parseOpenReviewUrl } from '@main/domains/zotero/translatorServer/openreview'
import { normalizeDoi } from '@shared/arxiv/domain'

/**
 * @description 抓取整程超时：本地解析 + 页面出站抓取的总预算。
 */
const WEB_TIMEOUT_MS = 20_000

/**
 * @description 超时中止识别：AbortSignal.timeout 触发的错误名（区分于取消与网络错误）。
 */
function isTimeoutAbort(e: unknown): boolean {
  const err = e as { name?: string, message?: string } | null
  return (
    err?.name === 'TimeoutError' || /timed?\s?out/i.test(err?.message ?? '')
  )
}

export const commands: Record<string, Cmd> = {
  /* 网页入库元数据抓取：接受论文网页链接或 DOI（裸 DOI 归一化为 DOI 链接） */
  fetch_web_metadata: async (d, a) => {
    const raw = String(a.input ?? '').trim()
    let target = raw
    const doi = normalizeDoi(raw)
    if (doi)
      target = `https://doi.org/${doi}`
    let protocol = ''
    try {
      protocol = new URL(target).protocol
    }
    catch {
      protocol = ''
    }
    if (protocol !== 'http:' && protocol !== 'https:') {
      throw new Error('请输入论文网页链接或 DOI')
    }
    try {
      const signal = AbortSignal.timeout(WEB_TIMEOUT_MS)
      const openReviewTarget = parseOpenReviewUrl(target)
      if (openReviewTarget)
        return await fetchOpenReviewMetadata(openReviewTarget, signal)
      const item = await d.translatorServer.fetchWeb(target, signal)
      return mapZoteroItem(item, target)
    }
    catch (e) {
      if (isTimeoutAbort(e)) {
        throw new Error(
          `网页元数据抓取超时（${WEB_TIMEOUT_MS / 1000}s），请稍后重试`,
        )
      }
      throw e
    }
  },
}
