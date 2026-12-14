/**
 * @description PDF 文档加载：doc URL 参数解析 + PdfDocClient 生命周期 + 每页 scale=1 尺寸。
 */

import { PdfDocClient } from '@renderer/features/pdf/pdfWorker/pdfClient'
import { type PageInfo, type PdfDocInit } from '@renderer/features/pdf/pdfWorker/pdfDocTypes'
import { logger } from '@renderer/lib/logger'
import { docInfoOf } from '@shared/docKey'
import { useCallback, useEffect, useMemo, useState } from 'react'

/**
 * @description 首屏已请求测量的页码；后台测量结束后使用 null。
 */
interface PagesMeta extends PdfDocInit {
  measuredPages: ReadonlySet<number> | null
}

/**
 * @description 加载当前阅读标签的 PDF 文档客户端与页尺寸。
 * @returns 文档客户端、页尺寸与加载错误状态。
 */
export default function usePdfDoc() {
  const docInfo = useMemo(() => docInfoOf(window.location.search), [])
  const [client, setClient] = useState<PdfDocClient | null>(null)
  const [pagesMeta, setPagesMeta] = useState<PagesMeta | null>(null)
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
        let measured: PageInfo[] | undefined
        const init = await c.init(buf, (pages) => {
          measured = pages
          if (alive) {
            setPagesMeta(prev => (prev
              ? {
                  ...prev,
                  pages: pages.map((page, index) => {
                    const old = prev.pages[index]
                    return old && old.width === page.width && old.height === page.height && old.rotation === page.rotation
                      && old.rawDims.pageX === page.rawDims.pageX && old.rawDims.pageY === page.rawDims.pageY
                      && old.rawDims.pageWidth === page.rawDims.pageWidth && old.rawDims.pageHeight === page.rawDims.pageHeight
                      ? old
                      : page
                  }),
                  measuredPages: null,
                }
              : prev))
          }
        })
        if (!alive) {
          c.destroy()
          return
        }
        setClient(c)
        setPagesMeta({
          ...init,
          pages: measured ?? init.pages,
          measuredPages: measured
            ? null
            : new Set([1]),
        })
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
  const measureOpeningPages = useCallback(async (pages: number[]) => {
    if (!client)
      return
    let measured: Record<number, PageInfo> = {}
    try {
      measured = await client.measurePages(pages)
    }
    catch (error) {
      logger().warn('读取 PDF 首屏页尺寸失败', error)
    }
    setPagesMeta((prev) => {
      if (!prev?.measuredPages)
        return prev
      const measuredPages = new Set(prev.measuredPages)
      const next = [...prev.pages]
      // 仅测量成功的页才标记已测：失败页保持缺失，由后台全量补齐完成放行打开门
      for (const page of pages) {
        if (measured[page]) {
          measuredPages.add(page)
          next[page - 1] = measured[page]
        }
      }
      return { ...prev, pages: next, measuredPages }
    })
  }, [client])
  /** 每页 scale=1 尺寸（虚拟化占位/fit 计算） */
  const pageInfos = pagesMeta?.pages
  const pageSizes = useMemo(
    () => pageInfos?.map(p => ({ w: p.width, h: p.height })) ?? [],
    [pageInfos],
  )
  return {
    docInfo,
    client,
    pagesMeta,
    docError,
    pageSizes,
    measureOpeningPages,
  }
}
