import type { PdfDocInit } from '../pdfWorker/pdfDocTypes'
// PDF 文档加载：doc URL 参数解析 + PdfDocClient 生命周期 + 每页 scale=1 尺寸。
import { useEffect, useMemo, useState } from 'react'
import { PdfDocClient } from '../pdfWorker/pdfClient'

/**
 * @description doc URL 参数解析：paperId::fileName（每标签一个 WebContentsView，壳通过参数指定文档）。
 */
export function docInfoOf(): { paperId: string, fileName: string } {
  const q = new URLSearchParams(window.location.search).get('doc') ?? ''
  const i = q.indexOf('::')
  return i > 0
    ? {
        paperId: q.slice(0, i),
        fileName: q.slice(i + 2),
      }
    : { paperId: '', fileName: '' }
}

/**
 * @description 加载当前阅读标签的 PDF 文档客户端与页尺寸。
 * @returns 文档客户端、页尺寸与加载错误状态。
 */
export default function usePdfDoc() {
  const docInfo = useMemo(docInfoOf, [])
  const [client, setClient] = useState<PdfDocClient | null>(null)
  const [pagesMeta, setPagesMeta] = useState<PdfDocInit | null>(null)
  const [docError, setDocError] = useState<string | null>(null)
  useEffect(() => {
    if (!docInfo.paperId)
      return
    let alive = true
    let c: PdfDocClient | null = null
    void (async () => {
      try {
        const buf = await window.api.readPdf(docInfo.paperId, docInfo.fileName)
        c = new PdfDocClient()
        const init = await c.init(buf, (pages) => {
          // 后台补齐的真实页尺寸整体替换（首屏 pages 自第 2 页起为第 1 页尺寸占位值）
          if (alive) {
            setPagesMeta(prev => (prev
              ? { ...prev, pages }
              : prev))
          }
        })
        if (!alive) {
          c.destroy()
          return
        }
        setClient(c)
        setPagesMeta(init)
      }
      catch (e) {
        if (alive)
          setDocError(String((e as Error)?.message || e))
      }
    })()
    return () => {
      alive = false
      c?.destroy()
    }
  }, [docInfo.paperId, docInfo.fileName])
  /** 每页 scale=1 尺寸（虚拟化占位/fit 计算） */
  const pageSizes = useMemo(
    () => (pagesMeta
      ? pagesMeta.pages.map(p => ({ w: p.width, h: p.height }))
      : []),
    [pagesMeta],
  )
  return {
    docInfo,
    client,
    pagesMeta,
    docError,
    pageSizes,
  }
}
