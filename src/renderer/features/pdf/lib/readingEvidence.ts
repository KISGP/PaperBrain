/**
 * @description 阅读进度证据采集：1s 心跳给文档计一次阅读时长，并给可见页累计停留（本 view 可见且持焦点才计），
 * 每 10s 批量上报主进程（report_reading）。门控与评分都在主进程——渲染层只产原始证据；
 * 文本量（每页字符数）在文档就绪后经 worker 取一次，随首次上报带给主进程。
 */

import { type PdfDocClient } from '@renderer/features/pdf/pdfWorker/pdfClient'
import { type MutableRefObject, useEffect, useRef } from 'react'

const TICK_MS = 1000
/**
 * @description 每 N 个心跳批量上报一次（损失上界 ≈ N 秒）。
 */
const FLUSH_EVERY_TICKS = 10

interface ReadingDelta {
  doc?: { totalPages: number, pageChars: number[] }
  activeSeconds?: number
  dwell?: Record<string, number>
}

/**
 * @description 阅读证据采集 hook：周期累计可见页停留与文档结构（一次上报），经 reportReading 发主进程；被「活跃阅读」门控拒绝的批次直接丢弃。
 */
export function useReadingEvidence(opts: {
  paperId: string
  client: PdfDocClient | null
  /** 可见页集合（单栏=当前页；双栏=当前行左右两页；横向=与视口相交的页），停留按集合逐页累计 */
  visiblePagesRef: MutableRefObject<number[]>
}): void {
  const { paperId, client, visiblePagesRef } = opts
  const dwellRef = useRef<Map<number, number>>(new Map())
  const docRef = useRef<ReadingDelta['doc'] | null>(null)
  const docSentRef = useRef(false)

  useEffect(() => {
    if (!paperId)
      return
    dwellRef.current = new Map()
    docRef.current = null
    docSentRef.current = false

    let alive = true
    let ticks = 0
    let statsBusy = false
    let activeSeconds = 0
    let readingTicks = 0

    // 批量冲刷：被门控拒绝（非活跃标签/失焦）时本批增量直接丢弃，不回灌
    const flush = () => {
      const dwell: Record<string, number> = {}
      for (const [p, sec] of dwellRef.current) {
        const v = Math.floor(Math.min(FLUSH_EVERY_TICKS, sec))
        if (v >= 1)
          dwell[String(p)] = v
      }
      dwellRef.current = new Map()
      const delta: ReadingDelta = {}
      if (activeSeconds > 0) {
        delta.activeSeconds = activeSeconds
        activeSeconds = 0
      }
      if (docRef.current && !docSentRef.current) {
        delta.doc = docRef.current
        docSentRef.current = true
      }
      if (Object.keys(dwell).length)
        delta.dwell = dwell
      if (!delta.doc && !delta.activeSeconds && !delta.dwell)
        return
      window.api.reportReading(paperId, delta).catch(() => {
        /* 主进程不可达：丢本批（周期上报自愈） */
      })
    }

    const timer = setInterval(() => {
      if (!alive)
        return
      // 采集门：可见 + 持焦点（后台标签的 view、失焦窗口不累计）；可见页集合逐页累计
      if (document.visibilityState === 'visible' && document.hasFocus()) {
        if (visiblePagesRef.current.some(p => p >= 1)) {
          activeSeconds += TICK_MS / 1000
          readingTicks++
        }
        for (const p of visiblePagesRef.current) {
          if (p >= 1)
            dwellRef.current.set(p, (dwellRef.current.get(p) ?? 0) + TICK_MS / 1000)
        }
      }
      // 累计有效阅读后再统计全文，避免快速切换文档触发全页提取。
      if (client && readingTicks >= 5 && document.hasFocus() && !docSentRef.current && docRef.current === null && !statsBusy) {
        statsBusy = true
        client
          .textStats()
          .then((s) => {
            if (alive)
              docRef.current = s
            statsBusy = false
          })
          .catch(() => {
            statsBusy = false
          })
      }
      ticks++
      if (ticks % FLUSH_EVERY_TICKS === 0)
        flush()
    }, TICK_MS)

    return () => {
      alive = false
      clearInterval(timer)
      // 卸载尽力冲刷（invoke 异步，view 销毁时不保证送达；常态依赖周期落库，损失 ≈10s）
      flush()
    }
  }, [paperId, client, visiblePagesRef])
}
