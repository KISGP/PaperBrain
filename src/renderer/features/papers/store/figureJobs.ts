/**
 * @description 图表提取任务态（前端内存，事件驱动）：进度显示用。
 * figures-progress → setProgress；figures-failed → markFailed；figures-idle → setIdle。
 */

import { create } from 'zustand'

export interface FigureJob {
  /** 正在提取的来源 PDF 名 */
  pdfName: string
  /** 当前页（1-based） */
  page: number
  totalPages: number
  /** 已截取图表数（该来源累计） */
  figures: number
  /** 最后一个来源是否失败（不影响后续来源继续） */
  failed?: boolean
}

interface FigureJobState {
  /** 提取进行中的论文（key = paperId） */
  byPaper: Record<string, FigureJob>
  /** 点击按钮后的乐观状态（等待第一个进度事件接管） */
  setPending: (paperId: string) => void
  setProgress: (p: {
    paperId: string
    pdfName: string
    page: number
    totalPages: number
    figures: number
  }) => void
  markFailed: (p: { paperId: string, pdfName: string }) => void
  setIdle: (paperId: string) => void
}

/**
 * @description 图表提取任务进度状态（按论文聚合，供 Rail 下载区与设置页消费）。
 */
export const useFigureJobs = create<FigureJobState>(set => ({
  byPaper: {},
  setPending: paperId =>
    set(s => ({
      byPaper: {
        ...s.byPaper,
        [paperId]: {
          pdfName: '…',
          page: 0,
          totalPages: 0,
          figures: 0,
        },
      },
    })),
  setProgress: p =>
    set(s => ({
      byPaper: {
        ...s.byPaper,
        [p.paperId]: {
          pdfName: p.pdfName,
          page: p.page,
          totalPages: p.totalPages,
          figures: p.figures,
        },
      },
    })),
  markFailed: p =>
    set((s) => {
      const cur = s.byPaper[p.paperId]
      if (!cur || cur.pdfName !== p.pdfName)
        return s
      return {
        byPaper: {
          ...s.byPaper,
          [p.paperId]: { ...cur, failed: true },
        },
      }
    }),
  setIdle: paperId =>
    set((s) => {
      if (!s.byPaper[paperId])
        return s
      const next = { ...s.byPaper }
      delete next[paperId]
      return { byPaper: next }
    }),
}))
