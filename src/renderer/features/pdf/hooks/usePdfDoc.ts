/**
 * @description PDF 文档加载：doc URL 参数解析 + PdfDocClient 生命周期 + 每页 scale=1 尺寸。
 */

import { PdfDocClient } from '@renderer/features/pdf/pdfWorker/pdfClient'
import { type PageInfo, type PdfDocInit } from '@renderer/features/pdf/pdfWorker/pdfDocTypes'
import { watchDocument } from '@renderer/lib/documentService'
import { logger } from '@renderer/lib/logger'
import { docInfoOf } from '@shared/docKey'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import toast from 'react-hot-toast'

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
  const activeRef = useRef<PdfDocClient | null>(null)
  const [client, setClient] = useState<PdfDocClient | null>(null)
  const [pagesMeta, setPagesMeta] = useState<PagesMeta | null>(null)
  const [docError, setDocError] = useState<string | null>(null)
  useEffect(() => {
    if (!docInfo.paperId)
      return
    let sequence = 0
    let loadedVersion = ''
    let loading: PdfDocClient | null = null
    const load = async (checkedVersion?: string) => {
      const token = ++sequence
      loading?.destroy()
      loading = null
      let c: PdfDocClient | null = null
      try {
        const version = checkedVersion ?? await window.api.attachmentVersion(docInfo.paperId, docInfo.fileName)
        if (token !== sequence || version === null || (version && version === loadedVersion))
          return
        const buf = await window.api.readPdf(docInfo.paperId, docInfo.fileName)
        if (token !== sequence)
          return
        c = new PdfDocClient()
        loading = c
        let measured: PageInfo[] | undefined
        const init = await c.init(buf, (pages) => {
          measured = pages
          if (activeRef.current === c) {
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
        if (token !== sequence)
          return
        loading = null
        const previous = activeRef.current
        activeRef.current = c
        loadedVersion = version
        setDocError(null)
        setClient(c)
        previous?.destroy()
        setPagesMeta({
          ...init,
          pages: measured ?? init.pages,
          measuredPages: measured
            ? null
            : new Set([1]),
        })
      }
      catch (e) {
        if (token !== sequence)
          return
        c?.destroy()
        loading = null
        const message = String((e as Error)?.message || e)
        logger().error('[pdf] 读取文档失败', message)
        if (activeRef.current)
          toast.error('PDF 更新失败，已保留上次打开的版本')
        else
          setDocError(message)
      }
    }
    const stop = watchDocument(docInfo.paperId, docInfo.fileName, version => void load(version))
    void load()
    return () => {
      sequence++
      stop()
      loading?.destroy()
      activeRef.current?.destroy()
      activeRef.current = null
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
    if (activeRef.current !== client)
      return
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
