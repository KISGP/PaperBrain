import type { FitMode } from '@renderer/features/pdf/lib/viewportEngine'
import { logger } from '@renderer/lib/logger'

/**
 * @description 单份 PDF 的本机阅读状态。
 */
export interface PdfReadingState {
  page: number
  ratioY: number
  scale: number
  fitMode: FitMode
}

const KEY_PREFIX = 'pb:pdfReading:'

function keyFor(paperId: string, fileName: string): string {
  return `${KEY_PREFIX}${encodeURIComponent(paperId)}:${encodeURIComponent(fileName)}`
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * @description 读取指定 PDF 的本机阅读状态。
 * @param paperId 论文 id。
 * @param fileName PDF 附件相对路径。
 * @returns 校验通过的阅读状态；缺失、损坏或存储不可用时返回 null。
 */
export function readPdfReadingState(paperId: string, fileName: string): PdfReadingState | null {
  try {
    const raw = localStorage.getItem(keyFor(paperId, fileName))
    if (!raw)
      return null

    const value: unknown = JSON.parse(raw)
    if (
      !isRecord(value)
      || !Number.isInteger(value.page)
      || (value.page as number) < 1
      || typeof value.ratioY !== 'number'
      || !Number.isFinite(value.ratioY)
      || value.ratioY < 0
      || value.ratioY > 1
      || typeof value.scale !== 'number'
      || !Number.isFinite(value.scale)
      || value.scale < 0.2
      || value.scale > 6
      || (value.fitMode !== 'none' && value.fitMode !== 'width' && value.fitMode !== 'height')
    ) {
      logger().warn('PDF 阅读状态无效，已回退默认值')
      return null
    }

    return {
      page: value.page as number,
      ratioY: value.ratioY,
      scale: value.scale,
      fitMode: value.fitMode,
    }
  }
  catch (error) {
    logger().warn(`读取 PDF 阅读状态失败：${String((error as Error)?.message ?? error)}`)
    return null
  }
}

/**
 * @description 保存指定 PDF 的本机阅读状态。
 * @param paperId 论文 id。
 * @param fileName PDF 附件相对路径。
 * @param state 要保存的阅读状态。
 */
export function writePdfReadingState(paperId: string, fileName: string, state: PdfReadingState): void {
  try {
    localStorage.setItem(keyFor(paperId, fileName), JSON.stringify(state))
  }
  catch (error) {
    logger().warn(`保存 PDF 阅读状态失败：${String((error as Error)?.message ?? error)}`)
  }
}
