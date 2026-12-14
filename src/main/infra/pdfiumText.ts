/**
 * @description PDF 文本层提取单点（pdfium wasm 原始模块直调）：逐字符取 Unicode 与字符盒，水平间隙
 * 超阈值合成词间空格——PDF 常把空格编码为字形定位而非空格字形，逐段取文会得到粘连词，
 * 显示破相且短语查询失配；同时剥除字形映射失败回吐的破损码点（判定源 @shared/lib/pdfiumChars）。
 * 消费方：检索 worker 全文索引、聊天 read_paper_text 和区域裁剪。
 */

import { PDFiumLibrary } from '@hyzyla/pdfium'
import { isBrokenCodepoint } from '@shared/lib/pdfiumChars'

/**
 * @description pdfium wasm 原始模块：emscripten 导出面（内存视图 + malloc/free + FPDF_* 函数）。
 */
export type PdfiumRawModule = {
  _malloc: (n: number) => number
  _free: (p: number) => number
  HEAPU8: Uint8Array
  HEAPF64: Float64Array
  HEAPF32: Float32Array
  HEAP32: Int32Array
  HEAPU16: Uint16Array
} & Record<string, (...args: number[]) => number>

/** 相邻字符水平间隙超过字宽该比例时判为词间空格（词距 ≈0.25em，紧排 <0.05em）。 */
const SPACE_GAP_RATIO = 0.15

let libPromise: Promise<PDFiumLibrary> | null = null

/**
 * @description pdfium 实例（进程级单例，首次调用时加载 wasm）。
 * @remarks PDFium 非线程安全，宿主进程内所有 pdfium 调用共享这一份 wasm 内存。
 */
export function getLib(): Promise<PDFiumLibrary> {
  if (!libPromise)
    libPromise = PDFiumLibrary.init()
  return libPromise
}

/**
 * @description 取 pdfium wasm 原始模块（进程级单例，挂在 PDFiumLibrary 包装实例上）。
 */
async function getRawModule(): Promise<PdfiumRawModule> {
  const lib = await getLib()
  return (lib as unknown as { module: PdfiumRawModule }).module
}

/**
 * @description 提取 PDF 各页文本：逐字符取 Unicode 与字符盒，水平间隙超字宽比例插空格，
 *  破损码点剥除，CR/LF 归一为单个换行。
 * @param bytes PDF 文件字节。
 * @param startPage 起始页（1 起；断点续传时自中断页继续）。
 * @param endPage 结束页（含），默认读至末页。
 * @param cached 已缓存的页码。
 * @returns 总页数与区间内未缓存的页文本。
 * @remarks 竖排/旋转文本的间隙判据不可靠，只可能多插空格，不影响索引与召回。
 */
export async function extractPdfPages(
  bytes: Uint8Array,
  startPage = 1,
  endPage = Infinity,
  cached?: { has: (page: number) => boolean },
): Promise<{ total: number, pages: Array<{ page: number, text: string }> }> {
  const P = await getRawModule()
  const docPtr = P._malloc(bytes.length)
  let doc = 0
  try {
    new Uint8Array(P.HEAPU8.buffer, docPtr, bytes.length).set(bytes)
    doc = P._FPDF_LoadMemDocument(docPtr, bytes.length, 0)
    if (!doc)
      throw new Error(`PDF 打开失败 err=${P._FPDF_GetLastError()}`)
    const total = P._FPDF_GetPageCount(doc)
    const from = Math.max(1, startPage)
    const pages: Array<{ page: number, text: string }> = []
    const box = P._malloc(32)
    try {
      for (let page = from; page <= Math.min(total, endPage); page += 1) {
        if (cached?.has(page))
          continue
        pages.push({
          page,
          text: extractPageText(P, doc, page - 1, box),
        })
      }
    }
    finally {
      P._free(box)
    }
    return { total, pages }
  }
  finally {
    if (doc)
      P._FPDF_CloseDocument(doc)
    P._free(docPtr)
  }
}

/**
 * @description 提取单页文本（调用方持有文档句柄，box 为复用的 4×double 输出缓冲）。
 * @param P pdfium 原始模块。
 * @param doc 文档句柄。
 * @param pageIndex 0 起页序。
 * @param box 字符盒输出缓冲（32 字节）。
 * @returns 页文本；页打开失败时为空串。
 */
function extractPageText(P: PdfiumRawModule, doc: number, pageIndex: number, box: number): string {
  const page = P._FPDF_LoadPage(doc, pageIndex)
  if (!page)
    return ''
  try {
    const textPage = P._FPDFText_LoadPage(page)
    if (!textPage)
      return ''
    try {
      const count = P._FPDFText_CountChars(textPage)
      let out = ''
      let lastCp = 0
      let prevRight = 0
      let prevWidth = 0
      let hasPrev = false
      for (let i = 0; i < count; i += 1) {
        const cp = P._FPDFText_GetUnicode(textPage, i)
        if (!cp) {
          hasPrev = false
          continue
        }
        if (cp === 0x0D) {
          out += '\n'
        }
        else if (cp === 0x0A) {
          if (lastCp !== 0x0D)
            out += '\n'
        }
        else {
          const boxed = P._FPDFText_GetCharBox(textPage, i, box, box + 8, box + 16, box + 24)
          const l = P.HEAPF64[box >> 3]
          const r = P.HEAPF64[(box + 8) >> 3]
          const width = r - l
          // 空格字形自身不参与间隙判定，避免「真实空格 + 合成空格」叠成双空格。
          if (cp !== 0x20 && boxed && hasPrev && width > 0) {
            const gap = l - prevRight
            if (gap > Math.max(prevWidth, width) * SPACE_GAP_RATIO)
              out += ' '
          }
          if (!isBrokenCodepoint(cp))
            out += String.fromCodePoint(cp)
          if (boxed && width > 0) {
            prevRight = r
            prevWidth = width
            hasPrev = true
          }
          else {
            hasPrev = false
          }
        }
        lastCp = cp
      }
      return out
    }
    finally {
      P._FPDFText_ClosePage(textPage)
    }
  }
  finally {
    P._FPDF_ClosePage(page)
  }
}
