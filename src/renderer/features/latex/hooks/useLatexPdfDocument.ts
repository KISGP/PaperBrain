import { PdfDocClient } from '@renderer/features/pdf/pdfWorker/pdfClient'
import { type PageInfo } from '@renderer/features/pdf/pdfWorker/pdfDocTypes'
import { logger } from '@renderer/lib/logger'
import { useEffect, useRef, useState } from 'react'

export interface LatexPdfDocument {
  /** 当前版本独占的文档线程。 */
  client: PdfDocClient
  /** 首屏使用首页尺寸占位，后台测量后补齐。 */
  pages: PageInfo[]
}

/**
 * @description 在文档线程加载预览，新版本就绪前保留上一版，关闭时释放在途和已显示的文档。
 * @param key 文件版本标识，无预览时为 null。
 * @param visible 隐藏期间暂停新请求。
 * @param read 从工作区读取 PDF 字节。
 */
export function useLatexPdfDocument(key: string | null, visible: boolean, read: () => Promise<ArrayBuffer>) {
  const activeRef = useRef<{ key: string, client: PdfDocClient } | null>(null)
  const [result, setResult] = useState<{ key: string, document: LatexPdfDocument | null, error: string } | null>(null)
  if (key === null && result)
    setResult(null)

  useEffect(() => () => {
    activeRef.current?.client.destroy()
    activeRef.current = null
  }, [])

  useEffect(() => {
    if (key === null) {
      activeRef.current?.client.destroy()
      activeRef.current = null
      return
    }
    if (!visible || activeRef.current?.key === key)
      return
    let alive = true
    let pending: PdfDocClient | null = null
    const load = async () => {
      const bytes = await read()
      if (!alive)
        return
      const client = new PdfDocClient()
      pending = client
      let measured: PageInfo[] | undefined
      const initial = await client.init(bytes, (pages) => {
        measured = pages
        if (activeRef.current?.client !== client)
          return
        setResult((prev) => {
          if (prev?.document?.client !== client)
            return prev
          // 等尺寸论文无需重排或重建已有文本层。
          const old = prev.document.pages
          const changed = pages.some((page, i) => {
            const before = old[i]
            return page.width !== before.width || page.height !== before.height || page.rotation !== before.rotation
              || page.rawDims.pageX !== before.rawDims.pageX || page.rawDims.pageY !== before.rawDims.pageY
              || page.rawDims.pageWidth !== before.rawDims.pageWidth || page.rawDims.pageHeight !== before.rawDims.pageHeight
          })
          return changed
            ? {
                ...prev,
                document: { client, pages },
              }
            : prev
        })
      })
      if (!alive)
        return
      const previous = activeRef.current
      activeRef.current = { key, client }
      pending = null
      setResult({
        key,
        document: { client, pages: measured ?? initial.pages },
        error: '',
      })
      previous?.client.destroy()
    }
    void load().catch((reason: unknown) => {
      if (!alive)
        return
      pending?.destroy()
      pending = null
      const error = String((reason as Error)?.message ?? reason)
      logger().warn(`读取 PDF 预览失败：${error}`)
      setResult(prev => ({ key, document: prev?.document ?? null, error }))
    })
    return () => {
      alive = false
      pending?.destroy()
    }
  }, [key, read, visible])

  return {
    document: key === null
      ? null
      : result?.document ?? null,
    loading: key !== null && key !== result?.key,
    error: key === result?.key
      ? result.error
      : '',
  }
}
