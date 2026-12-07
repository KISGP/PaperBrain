/**
 * @description 主进程区域裁剪单点：pdfium（infra/pdfiumText 共享 wasm 实例）按 pt 矩形局部渲染为 PNG base64。
 * 「添加到聊天」的区域截图走此处；提取管线的批量裁剪在 worker 内独立实现。
 */

import type { AttachmentFiles } from '@main/domains/extract/attachmentFiles'
import type { Core } from '@main/infra/core'
import type { PdfiumRawModule } from '@main/infra/pdfiumText'
import type { FormulaRegionRect } from '@shared/types'
import { bgrxToRgba, encodePng } from '@main/domains/extract/pipeline/png'
import { attachmentPath } from '@main/infra/paths'
import { getLib } from '@main/infra/pdfiumText'
import { readFileSync } from 'fs-extra'

/**
 * @description 截图渲染倍率（相对页面 pt）：公式/图表给 VLM 读图，4× 已超过常见视觉编码分辨率。
 */
const CROP_SCALE = 4
/**
 * @description 区域截图的最大像素数（RGBA 缓冲约 4 字节/像素，超限自动降采样）。
 */
const MAX_CROP_PIXELS = 24_000_000

/**
 * @description 单页矩形区域渲染为 PNG（负偏移窗口局部渲染，对齐 worker 裁剪语义）。
 * @returns 无效区域（越界后无可见面积）返回 null。
 */
async function cropRegionPng(
  pdfPath: string,
  page: number,
  rect: FormulaRegionRect,
): Promise<{ png: Buffer, w: number, h: number } | null> {
  const lib = await getLib()
  const P = (lib as unknown as { module: PdfiumRawModule }).module
  const bytes = readFileSync(pdfPath)
  const docPtr = P._malloc(bytes.length)
  new Uint8Array(P.HEAPU8.buffer, docPtr, bytes.length).set(bytes)
  let doc = 0
  let pagePtr = 0
  try {
    doc = P._FPDF_LoadMemDocument(docPtr, bytes.length, 0)
    if (!doc)
      throw new Error(`PDF 打开失败 err=${P._FPDF_GetLastError()}`)
    pagePtr = P._FPDF_LoadPage(doc, page - 1)
    if (!pagePtr)
      throw new Error(`第 ${page} 页加载失败`)
    const pageW = P._FPDF_GetPageWidth(pagePtr)
    const pageH = P._FPDF_GetPageHeight(pagePtr)
    // 超大区域按像素上限降采样，避免主进程分配数百 MB 缓冲
    const rectArea = Math.max(1, (rect.x2 - rect.x1) * (rect.y2 - rect.y1))
    const scale = Math.min(CROP_SCALE, Math.sqrt(MAX_CROP_PIXELS / rectArea))
    const sx = Math.max(0, Math.round(rect.x1 * scale))
    const sy = Math.max(0, Math.round(rect.y1 * scale))
    const sw = Math.max(1, Math.round((rect.x2 - rect.x1) * scale))
    const sh = Math.max(1, Math.round((rect.y2 - rect.y1) * scale))
    const cw = Math.min(sw, Math.ceil(pageW * scale) - sx)
    const ch = Math.min(sh, Math.ceil(pageH * scale) - sy)
    if (cw <= 0 || ch <= 0)
      return null
    const bmp = P._FPDFBitmap_Create(cw, ch, 0)
    try {
      P._FPDFBitmap_FillRect(bmp, 0, 0, cw, ch, 0xFFFFFFFF)
      P._FPDF_RenderPageBitmap(bmp, pagePtr, -sx, -sy, Math.ceil(pageW * scale), Math.ceil(pageH * scale), 0, 0)
      const buf = P._FPDFBitmap_GetBuffer(bmp)
      const rgba = bgrxToRgba(new Uint8Array(P.HEAPU8.buffer, buf, cw * ch * 4).slice())
      return {
        png: encodePng(rgba, cw, ch),
        w: cw,
        h: ch,
      }
    }
    finally {
      P._FPDFBitmap_Destroy(bmp)
    }
  }
  finally {
    if (pagePtr)
      P._FPDF_ClosePage(pagePtr)
    if (doc)
      P._FPDF_CloseDocument(doc)
    P._free(docPtr)
  }
}

/**
 * @description 「添加到聊天」区域截图：按论文附件 + 页码 + pt 矩形现场渲染裁剪。
 * @param core 存储上下文。
 * @param files 附件行读取端口。
 * @throws 附件不存在、非 PDF、文件缺失或区域无效时抛错。
 */
export async function cropChatImage(
  core: Core,
  files: AttachmentFiles,
  args: { paperId: string, fileName: string, page: number, rect: FormulaRegionRect },
): Promise<{ data: string, mimeType: string }> {
  const view = files.getAttachmentByItem(args.paperId, args.fileName)
  if (!view)
    throw new Error('PDF 附件不存在')
  if (String(view.ext).toLowerCase() !== 'pdf')
    throw new Error('仅支持 PDF 页面区域截图')
  const att = files.getAttachment(view.id)
  if (!att)
    throw new Error('PDF 附件不存在')
  const pdfPath = attachmentPath(core, args.paperId, String(att.file_name))
  const crop = await cropRegionPng(pdfPath, args.page, args.rect)
  if (!crop)
    throw new Error('区域无效')
  return {
    data: crop.png.toString('base64'),
    mimeType: 'image/png',
  }
}
