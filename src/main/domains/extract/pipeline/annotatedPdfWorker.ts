import type { AnnotatedPdfRequest, AnnotatedPdfResult } from '@main/domains/extract/pipeline/annotatedPdfMessages'
import type { PdfiumFileModule } from '@main/infra/pdfiumFile'
import type { LayoutBox } from '@shared/lib/layoutModel'
import { getPdfiumFileModule, openPdfiumFile, savePdfiumFile } from '@main/infra/pdfiumFile'
import { LAYOUT_CLS_COLORS, LAYOUT_CLS_NAMES, LAYOUT_MODEL } from '@shared/lib/layoutModel'
import { PDFDocument, rgb, StandardFonts } from 'pdf-lib'

const { parentPort } = process

/**
 * @description 逐页画标注并保存增量副本。
 */
async function exportPdf(pdfPath: string, stagingPath: string): Promise<number> {
  const P = await getPdfiumFileModule()
  const source = openPdfiumFile(P, pdfPath)
  try {
    const pageCount = P._FPDF_GetPageCount(source.doc)
    source.checkRead()
    if (!pageCount)
      throw new Error('PDF 没有可导出的页面')

    for (let page = 1; page <= pageCount; page++) {
      const boxes = await requestBoxes(page)
      if (!boxes.length)
        continue
      const pagePtr = P._FPDF_LoadPage(source.doc, page - 1)
      try {
        source.checkRead()
        if (!pagePtr)
          throw new Error(`页面加载失败 page=${page}`)
        const width = P._FPDF_GetPageWidth(pagePtr)
        const height = P._FPDF_GetPageHeight(pagePtr)
        const overlay = await drawOverlay(width, height, boxes)
        insertOverlay(P, source.doc, pagePtr, width, height, overlay)
        source.checkRead()
      }
      finally {
        if (pagePtr)
          P._FPDF_ClosePage(pagePtr)
      }
    }

    savePdfiumFile(P, source, stagingPath)
    return pageCount
  }
  finally {
    source.close()
  }
}

/**
 * @description 请求当前页检测框，并等待结果后再推进导出。
 */
function requestBoxes(page: number): Promise<LayoutBox[]> {
  return new Promise((resolve, reject) => {
    parentPort.once('message', ({ data }: { data: AnnotatedPdfRequest }) => {
      if (data?.type !== 'boxes' || data.page !== page) {
        reject(new Error(`收到不匹配的检测响应 page=${page}`))
        return
      }
      resolve(data.boxes)
    })
    post({ type: 'detect', page })
  })
}

/**
 * @description 生成与检测视口同尺寸的单页透明矢量图层。
 * @remarks PDF 图层原点在左下角，检测框坐标原点在左上角。
 */
async function drawOverlay(width: number, height: number, boxes: LayoutBox[]): Promise<Uint8Array> {
  const pdf = await PDFDocument.create({ updateMetadata: false })
  const layer = pdf.addPage([width, height])
  const font = await pdf.embedFont(StandardFonts.Helvetica)
  const fontSize = 6.5
  const labelHeight = 9

  for (const box of boxes) {
    if (![
      box.x1,
      box.y1,
      box.x2,
      box.y2,
      box.score,
    ].every(Number.isFinite) || box.x2 <= box.x1 || box.y2 <= box.y1) {
      continue
    }
    const [r, g, b] = LAYOUT_CLS_COLORS[box.cls] ?? [128, 128, 128]
    const color = rgb(r / 255, g / 255, b / 255)
    const bottom = height - box.y1
    layer.drawRectangle({
      x: box.x1,
      y: height - box.y2,
      width: box.x2 - box.x1,
      height: box.y2 - box.y1,
      borderColor: color,
      borderWidth: 1.5,
    })

    const label = `${LAYOUT_CLS_NAMES[box.cls] ?? `cls${box.cls}`} ${box.score.toFixed(2)}`
    const labelWidth = font.widthOfTextAtSize(label, fontSize) + 6
    const labelX = Math.max(0, Math.min(box.x1, width - labelWidth))
    const labelY = Math.max(0, Math.min(bottom, height - labelHeight))
    layer.drawRectangle({
      x: labelX,
      y: labelY,
      width: labelWidth,
      height: labelHeight,
      color,
    })
    layer.drawText(label, {
      x: labelX + 3,
      y: labelY + 2.5,
      size: fontSize,
      font,
      color: rgb(1, 1, 1),
    })
  }

  return pdf.save({ useObjectStreams: false })
}

/**
 * @description 将透明页作为 Form XObject 附加到源页并更新内容流。
 * @remarks 三个基点使用检测渲染的设备坐标系，包含页面旋转和裁剪原点。
 */
function insertOverlay(
  P: PdfiumFileModule,
  doc: number,
  pagePtr: number,
  width: number,
  height: number,
  bytes: Uint8Array,
): void {
  const buffer = P._malloc(bytes.length)
  if (!buffer)
    throw new Error('无法分配 PDF 标注图层缓冲')
  let overlayDoc = 0
  let xObject = 0
  try {
    P.HEAPU8.set(bytes, buffer >>> 0)
    overlayDoc = P._FPDF_LoadMemDocument(buffer, bytes.length, 0)
    if (!overlayDoc)
      throw new Error('无法打开 PDF 标注图层')
    xObject = P._FPDF_NewXObjectFromPage(doc, overlayDoc, 0)
    if (!xObject)
      throw new Error('无法导入 PDF 标注图层')

    const coords = P._malloc(16)
    if (!coords)
      throw new Error('无法分配 PDF 坐标缓冲')
    try {
      const size = LAYOUT_MODEL.inputSize
      const toPage = (x: number, y: number) => {
        if (!P._FPDF_DeviceToPage(pagePtr, 0, 0, size, size, 0, x, y, coords, coords + 8))
          throw new Error('无法转换 PDF 标注坐标')
        const index = coords >>> 3
        return { x: P.HEAPF64[index], y: P.HEAPF64[index + 1] }
      }
      const origin = toPage(0, size)
      const right = toPage(size, size)
      const top = toPage(0, 0)
      const form = P._FPDF_NewFormObjectFromXObject(xObject)
      if (!form)
        throw new Error('无法创建 PDF 标注对象')
      P._FPDFPageObj_Transform(
        form,
        (right.x - origin.x) / width,
        (right.y - origin.y) / width,
        (top.x - origin.x) / height,
        (top.y - origin.y) / height,
        origin.x,
        origin.y,
      )
      P._FPDFPage_InsertObject(pagePtr, form)
      if (!P._FPDFPage_GenerateContent(pagePtr))
        throw new Error('无法更新 PDF 页面内容')
    }
    finally {
      P._free(coords)
    }
  }
  finally {
    if (xObject)
      P._FPDF_CloseXObject(xObject)
    // 关闭图层文档后才能释放其输入缓冲。
    if (overlayDoc)
      P._FPDF_CloseDocument(overlayDoc)
    P._free(buffer)
  }
}

/**
 * @description 向主进程发送单页请求或导出终态。
 */
function post(message: AnnotatedPdfResult): void {
  parentPort.postMessage(message)
}

parentPort.once('message', ({ data }: { data: AnnotatedPdfRequest }) => {
  if (data?.type !== 'start') {
    post({ type: 'failed', error: '缺少标注 PDF 启动参数' })
    return
  }
  void exportPdf(data.pdfPath, data.stagingPath).then(
    pageCount => post({ type: 'done', pageCount }),
    (error: unknown) => post({
      type: 'failed',
      error: error instanceof Error
        ? error.message
        : String(error),
    }),
  )
})
