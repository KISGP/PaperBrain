import type { PdfPreviewSynctexPoint } from '@renderer/features/latex/components/PdfPreviewPage'
import type { PDFDocumentProxy } from 'pdfjs-dist/types/src/display/api'
import PdfPreviewPage from '@renderer/features/latex/components/PdfPreviewPage'
import { useSettledWidth } from '@renderer/lib/useSettledWidth'
import { FileWarning } from 'lucide-react'
import * as pdfjs from 'pdfjs-dist'
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl

/**
 * @description LaTeX PDF 预览：由 pdf.js 按可视范围渲染页面，并按预览版本刷新。
 */
export default function LatexPdfPreview({
  paperId,
  workspaceRoot,
  entryFile,
  version,
  onSynctexEdit,
}: {
  paperId: string
  workspaceRoot: string
  entryFile: string
  version: number
  onSynctexEdit?: (point: PdfPreviewSynctexPoint) => void
}) {
  const viewportRef = useRef<HTMLDivElement>(null)
  const previewKey = JSON.stringify([
    paperId,
    workspaceRoot,
    entryFile,
    version,
  ])
  const [result, setResult] = useState<{
    document: PDFDocumentProxy | null
    error: string
  } | null>(null)
  // previewVersion 每轮编译归零后从 1 重计，previewKey 会在不同编译间重复出现；以 seenKey
  // 记录上一渲染见过的 key，key 一变化就在渲染期作废旧结果，避免已销毁的文档被当成当前预览复用
  const [seenKey, setSeenKey] = useState(previewKey)
  if (seenKey !== previewKey) {
    setSeenKey(previewKey)
    setResult(null)
  }
  // 滚动跟踪出的当前页码；同入口文件重编译后滚回该页。
  const currentPageRef = useRef(1)
  // 上一个成功加载的入口文件：区分「同文件重编译」（恢复页码）与「换了入口」（回第 1 页）。
  const loadedEntryRef = useRef('')
  // 待恢复页码；大于 0 表示新文档提交后需要滚回，恢复完成后归零。
  const restorePageRef = useRef(0)
  const width = useSettledWidth(viewportRef, 250)
  const canLoad = version >= 1 && !!entryFile
  const previewDocument = canLoad
    ? result?.document ?? null
    : null
  const loading = canLoad && result === null
  const error = result?.error ?? ''

  // 视口顶边所在页记为当前页；页面列表为空是文档销毁期间的内容塌缩，此时滚动复位不代表翻页。
  const syncCurrentPage = useCallback(() => {
    const viewport = viewportRef.current
    if (!viewport)
      return
    const pages = viewport.querySelectorAll<HTMLElement>('[data-latex-page]')
    if (pages.length === 0)
      return
    const viewportTop = viewport.getBoundingClientRect().top
    let current = 1
    for (const page of pages) {
      if (page.getBoundingClientRect().bottom <= viewportTop)
        current++
      else
        break
    }
    currentPageRef.current = current
  }, [])

  useEffect(() => {
    if (!canLoad)
      return
    let alive = true
    let loaded: PDFDocumentProxy | null = null
    void window.api
      .latexPreviewRead(paperId, workspaceRoot, entryFile)
      .then(bytes => pdfjs.getDocument({
        data: new Uint8Array(bytes),
      }).promise)
      .then((next) => {
        loaded = next
        if (!alive) {
          void next.destroy()
          return
        }
        // 同入口文件重编译恢复原页码（页数缩减时夹到最后一页）；换入口文件回到第 1 页。
        const restorePage = loadedEntryRef.current === entryFile
          ? Math.min(currentPageRef.current, next.numPages)
          : 1
        loadedEntryRef.current = entryFile
        currentPageRef.current = restorePage
        restorePageRef.current = restorePage > 1
          ? restorePage
          : 0
        setResult({ document: next, error: '' })
      })
      .catch((e) => {
        if (alive) {
          setResult({
            document: null,
            error: String((e as Error)?.message ?? e),
          })
        }
      })
    return () => {
      alive = false
      if (loaded)
        void loaded.destroy()
    }
  }, [
    paperId,
    workspaceRoot,
    entryFile,
    canLoad,
  ])

  // 新文档提交后滚回原页码：各页高度要等 getPage 返回才写入内联样式，期间布局塌缩，需等目标页
  // 及其前所有页高度就位再定位，否则按塌缩布局算出的偏移会落错。
  useLayoutEffect(() => {
    const restorePage = restorePageRef.current
    const viewport = viewportRef.current
    if (!restorePage || !previewDocument || !viewport)
      return
    let raf = 0
    let attempts = 0
    const step = () => {
      if (restorePageRef.current === 0)
        return
      const pages = Array.from(viewport.querySelectorAll<HTMLElement>('[data-latex-page]'))
      const target = pages.find(el => Number(el.dataset.latexPage) === restorePage)
      // 内联高度写在包装层内 PdfPreviewPage 的根节点上（包装层自身无高度），getPage 返回后才写入
      const pageReady = (el: HTMLElement): boolean => {
        const page = el.firstElementChild
        return page instanceof HTMLElement && page.style.height !== ''
      }
      const settled = !!target
        && pageReady(target)
        && pages.slice(0, restorePage - 1).every(pageReady)
      if (target && settled) {
        restorePageRef.current = 0
        viewport.scrollTop += target.getBoundingClientRect().top - viewport.getBoundingClientRect().top
        return
      }
      // 高度长时间未就位则放弃恢复，避免无限轮询。
      if (++attempts < 240)
        raf = requestAnimationFrame(step)
      else
        restorePageRef.current = 0
    }
    raf = requestAnimationFrame(step)
    return () => cancelAnimationFrame(raf)
  }, [previewDocument])

  return (
    <div className="flex h-full min-h-0 flex-col bg-panel-soft">
      {previewDocument
        ? (
            <div className="flex h-9 flex-none items-center justify-center gap-2 border-b border-hairline text-sm text-muted">
              <span className="tabular-nums">
                共
                {previewDocument.numPages}
                {' '}
                页
              </span>
            </div>
          )
        : null}
      <div ref={viewportRef} className="min-h-0 flex-1 overflow-auto p-4" onScroll={syncCurrentPage}>
        {previewDocument
          ? (
              <div className="flex min-w-0 flex-col items-center gap-4">
                {Array.from({ length: previewDocument.numPages }, (_, index) => index + 1).map(pageNumber => (
                  <div key={`${entryFile}:${version}:${pageNumber}`} data-latex-page={pageNumber}>
                    <PdfPreviewPage
                      document={previewDocument}
                      pageNumber={pageNumber}
                      width={width}
                      maxScale={2}
                      root={viewportRef.current}
                      className="flex min-h-24 flex-col items-center bg-white shadow-md"
                      onSynctexEdit={onSynctexEdit}
                    />
                  </div>
                ))}
              </div>
            )
          : null}
        {!previewDocument
          ? (
              <div className="flex h-full min-h-48 items-center justify-center text-center text-sm text-muted">
                {loading
                  ? '正在加载 PDF…'
                  : error
                    ? (
                        <span className="flex max-w-md items-center gap-2 text-danger-text">
                          <FileWarning size={16} className="flex-none" />
                          <span>{error}</span>
                        </span>
                      )
                    : version < 1
                      ? '生成 PDF 后将在此处预览'
                      : '等待 PDF 预览'}
              </div>
            )
          : null}
      </div>
      {error && previewDocument
        ? <div className="border-t border-hairline px-3 py-2 text-xs text-danger-text">{error}</div>
        : null}
    </div>
  )
}
