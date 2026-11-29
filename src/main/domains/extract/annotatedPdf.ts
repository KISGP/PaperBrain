import type { PDFiumLibrary } from '@hyzyla/pdfium'
import type { LayoutBox } from '@shared/lib/layoutModel'
import type { Core, Emitter } from '../../infra/core'
import type { PdfiumRawModule } from '../../infra/pdfiumText'
import type { AttachmentFiles } from './attachmentFiles'
import type { DetectPool } from './detectPool'
import { join } from 'node:path'
import { deflateSync } from 'node:zlib'
import { LAYOUT_CLS_COLORS, LAYOUT_CLS_NAMES } from '@shared/lib/layoutModel'
import log from 'electron-log/main'
// 检测标注 PDF 生成（光栅路线）：按当前所选版面模型逐页取框（缺页经检测池补检）→
// 每页两遍渲染 diff 提字（text obj 黑字在 content 层；两图亮度差=字像素）→ 像素叠类别色
// 线框与框顶外色块 → 手写 PDF 组装器把位图作为 FlateDecode 图片页打包（零 pdfium 写 API，
// 规避该构建 path 不渲染/图片对象签名 mismatch 的缺陷）→ 写 `<原名>.layout.pdf` 并复用/
// 插入非主附件行。完成/失败经 layout-pdf-ready/failed 事件。
import { existsSync, readFileSync, writeFileSync } from 'fs-extra'
import { attachmentPath, resolveFolder } from '../../infra/paths'
import { getLib } from '../../infra/pdfiumText'
import { installedLayoutFile } from './modelAssets'

const genLog = log.scope('annotated-pdf')

/**
 * @description 标注 PDF 生成依赖（存储上下文 + 检测池 + 事件广播）。
 */
export interface AnnotatedPdfDeps {
  core: Core
  detectPool: DetectPool
  emit: Emitter
  files: AttachmentFiles
}

/**
 * @description 标注位图渲染倍率（相对页面 pt 尺寸）。
 */
const RENDER_SCALE = 2

// 生成中登记（附件 id 键）：同一附件并发触发直接拒绝
const generating = new Set<string>()

/**
 * @description 触发生成检测标注 PDF（后台执行，本调用只做前置校验）。
 * @param deps 生成依赖。
 * @param paperId 论文 id。
 * @param attachmentId 源 PDF 附件 id。
 * @remarks 先复用已有的页框缓存，需补检时使用启动时的模型路径。
 */
export function generateAnnotatedPdf(deps: AnnotatedPdfDeps, paperId: string, attachmentId: string): void {
  if (generating.has(attachmentId))
    throw new Error('该附件的标注 PDF 正在生成中')
  const att = deps.files.getAttachment(attachmentId)
  if (!att || att.item_id !== paperId)
    throw new Error('附件不存在')
  if (String(att.ext).toLowerCase() !== 'pdf')
    throw new Error('仅支持 PDF 附件生成标注')
  const modelPath = installedLayoutFile(deps.core)
  const fileName = String(att.file_name)
  generating.add(attachmentId)
  void run(deps, paperId, attachmentId, fileName, modelPath)
    .catch((e: unknown) => {
      const message = e instanceof Error
        ? e.message
        : String(e)
      genLog.error(`标注 PDF 生成失败 ${paperId} :: ${fileName}: ${message}`)
      deps.emit('layout-pdf-failed', {
        paperId,
        attachmentId,
        fileName,
        error: message,
      })
    })
    .finally(() => generating.delete(attachmentId))
}

/**
 * @description 生成主流程：逐页补检取框 → 光栅管线（两遍渲染 diff 提字 + 像素叠标注）→
 *  图片页 PDF 组装 → 写盘 → 附件行。
 */
async function run(
  deps: AnnotatedPdfDeps,
  paperId: string,
  attachmentId: string,
  fileName: string,
  modelPath: string | null,
): Promise<void> {
  const { core, detectPool, emit } = deps
  const pdfPath = attachmentPath(core, paperId, fileName)
  if (!existsSync(pdfPath))
    throw new Error('PDF 文件不存在')
  const outName = `${fileName.replace(/\.pdf$/i, '')}.layout.pdf`

  const lib = await getLib()
  const P = (lib as unknown as { module: PdfiumRawModule }).module
  const pageCount = await pageCountOf(lib, pdfPath)

  const pages: Array<{ page: number, boxes: LayoutBox[] }> = []
  for (let p = 1; p <= pageCount; p++) {
    pages.push({
      page: p,
      boxes: await detectPool.request(
        {
          pdfPath,
          page: p,
          attachmentId,
          modelPath,
        },
        50,
        `annotate:${attachmentId}`,
      ),
    })
  }

  const bytes = readFileSync(pdfPath)
  const docPtr = P._malloc(bytes.length)
  new Uint8Array(P.HEAPU8.buffer, docPtr, bytes.length).set(bytes)
  let doc = 0
  let font = 0
  const pageImages: Array<{ pw: number, ph: number, w: number, h: number, rgb: Uint8Array }> = []
  try {
    doc = P._FPDF_LoadMemDocument(docPtr, bytes.length, 0)
    if (!doc)
      throw new Error(`PDF 打开失败 err=${P._FPDF_GetLastError()}`)
    // 嵌入标签字体（pdfium wasm 无标准字体支持；失败降级为无字标签）
    try {
      const fontBytes = readFileSync('C:/Windows/Fonts/arial.ttf')
      const fontPtr = P._malloc(fontBytes.length)
      new Uint8Array(P.HEAPU8.buffer, fontPtr, fontBytes.length).set(fontBytes)
      font = P._FPDFText_LoadFont(doc, fontPtr, fontBytes.length, 1, 0)
      P._free(fontPtr)
    }
    catch (e) {
      genLog.warn(`标注字体嵌入失败（标签降级为无字）: ${e instanceof Error
        ? e.message
        : String(e)}`)
    }

    for (const { page, boxes } of pages) {
      const pagePtr = P._FPDF_LoadPage(doc, page - 1)
      if (!pagePtr)
        continue
      try {
        const pageW = P._FPDF_GetPageWidth(pagePtr)
        const pageH = P._FPDF_GetPageHeight(pagePtr)
        const w = Math.floor(pageW * RENDER_SCALE)
        const h = Math.floor(pageH * RENDER_SCALE)
        const img1 = renderPageBitmap(P, pagePtr, w, h)
        if (font)
          insertLabels(P, doc, font, pagePtr, pageH, boxes)
        P._FPDFPage_GenerateContent(pagePtr)
        const img2 = renderPageBitmap(P, pagePtr, w, h)
        const imgA = overlay(img1, img2, boxes, pageH, w, h)
        const rgb = new Uint8Array(w * h * 3)
        for (let i = 0; i < w * h; i++) {
          rgb[i * 3] = imgA[i * 4]
          rgb[i * 3 + 1] = imgA[i * 4 + 1]
          rgb[i * 3 + 2] = imgA[i * 4 + 2]
        }
        pageImages.push({ pw: pageW, ph: pageH, w, h, rgb })
      }
      finally {
        P._FPDF_ClosePage(pagePtr)
      }
    }
  }
  finally {
    if (doc)
      P._FPDF_CloseDocument(doc)
    P._free(docPtr)
  }

  const pdf = buildImagePdf(pageImages)
  writeFileSync(join(resolveFolder(core, paperId), outName), pdf)
  if (!deps.files.getAttachmentByItem(paperId, outName)) {
    deps.files.insertAttachment(paperId, 'pdf', outName, { isMain: false })
  }
  genLog.info(`标注 PDF 生成完成 ${paperId} :: ${outName}（${pages.length} 页）`)
  emit('layout-pdf-ready', { paperId, attachmentId, fileName: outName })
}

/**
 * @description 取整册页数（高层 API 临时打开文档）。
 */
async function pageCountOf(lib: PDFiumLibrary, pdfPath: string): Promise<number> {
  const doc = await lib.loadDocument(new Uint8Array(readFileSync(pdfPath)))
  try {
    return doc.getPageCount()
  }
  finally {
    doc.destroy()
  }
}

/**
 * @description 渲染单页位图（RGBA；BGRx 转序）。
 */
function renderPageBitmap(P: PdfiumRawModule, pagePtr: number, w: number, h: number): Uint8Array {
  const bmp = P._FPDFBitmap_Create(w, h, 0)
  try {
    P._FPDFBitmap_FillRect(bmp, 0, 0, w, h, 0xFFFFFFFF)
    P._FPDF_RenderPageBitmap(bmp, pagePtr, 0, 0, w, h, 0, 0)
    const buf = P._FPDFBitmap_GetBuffer(bmp)
    const rgba = new Uint8Array(P.HEAPU8.buffer, buf, w * h * 4).slice()
    for (let i = 0; i < rgba.length; i += 4) {
      const b = rgba[i]
      rgba[i] = rgba[i + 2]
      rgba[i + 2] = b
    }
    return rgba
  }
  finally {
    P._FPDFBitmap_Destroy(bmp)
  }
}

/**
 * @description 插入标签文字对象（「类名 置信度」串，框顶线外色块内基线；content 层，
 *  后续 diff 提字以白色贴回色块上）。
 */
function insertLabels(
  P: PdfiumRawModule,
  doc: number,
  font: number,
  pagePtr: number,
  pageH: number,
  boxes: LayoutBox[],
): void {
  for (const box of boxes) {
    const label = `${LAYOUT_CLS_NAMES[box.cls] ?? `cls${box.cls}`} ${box.score.toFixed(2)}`
    const tbuf = P._malloc(label.length * 2 + 2)
    try {
      for (let i = 0; i < label.length; i++) P.HEAPU16[(tbuf >> 1) + i] = label.charCodeAt(i)
      P.HEAPU16[(tbuf >> 1) + label.length] = 0
      const tobj = P._FPDFPageObj_CreateTextObj(doc, font, 6.5)
      if (!tobj)
        continue
      P._FPDFText_SetText(tobj, tbuf)
      // 基线落在框顶线外色块内（色块 y-up 范围 pageH-y1 .. pageH-y1+9）
      P._FPDFPageObj_Transform(tobj, 1, 0, 0, 1, box.x1 + 3, pageH - box.y1 + 2.5)
      P._FPDFPage_InsertObject(pagePtr, tobj)
    }
    finally {
      P._free(tbuf)
    }
  }
}

/**
 * @description 像素叠标注：类别色线框（1.5pt）+ 框顶线外色块（9pt，宽按「类名 置信度」
 *  整串估算）+ 两遍渲染 diff 提字以白色叠上（白字落在类色块内，对齐标注工具观感）。
 */
function overlay(
  img1: Uint8Array,
  img2: Uint8Array,
  boxes: LayoutBox[],
  pageH: number,
  w: number,
  h: number,
): Uint8Array {
  const imgA = new Uint8Array(img1)
  const px = (x: number, y: number, c: [number, number, number], a: number): void => {
    if (x < 0 || y < 0 || x >= w || y >= h)
      return
    const i = (y * w + x) * 4
    const na = a / 255
    imgA[i] = imgA[i] * (1 - na) + c[0] * na
    imgA[i + 1] = imgA[i + 1] * (1 - na) + c[1] * na
    imgA[i + 2] = imgA[i + 2] * (1 - na) + c[2] * na
  }
  const fillRectPx = (x1: number, y1: number, x2: number, y2: number, c: [number, number, number], a: number): void => {
    const sx = Math.round(x1 * RENDER_SCALE)
    const sy = Math.round(y1 * RENDER_SCALE)
    const ex = Math.round(x2 * RENDER_SCALE)
    const ey = Math.round(y2 * RENDER_SCALE)
    for (let y = sy; y < ey; y++) {
      for (let x = sx; x < ex; x++) px(x, y, c, a)
    }
  }
  for (const box of boxes) {
    const color = LAYOUT_CLS_COLORS[box.cls] ?? [128, 128, 128]
    const t = 1.5
    fillRectPx(box.x1, box.y1, box.x2, box.y1 + t, color, 255)
    fillRectPx(box.x1, box.y2 - t, box.x2, box.y2, color, 255)
    fillRectPx(box.x1, box.y1, box.x1 + t, box.y2, color, 255)
    fillRectPx(box.x2 - t, box.y1, box.x2, box.y2, color, 255)
    // 框顶线外色块：宽按「类名 置信度」整串估算（白字将叠在其上）
    const label = `${LAYOUT_CLS_NAMES[box.cls] ?? `cls${box.cls}`} ${box.score.toFixed(2)}`
    const blockW = label.length * 4.2 + 6
    fillRectPx(box.x1, box.y1 - 9, box.x1 + blockW, box.y1, color, 255)
  }
  // diff 提字：img2 较暗处 = 标签字；以白色叠上（画在色块区域即类色块内白字，
  // 色块外残留—如标签恰跨页面深色内容—亦为白字，视觉可接受）
  for (let i = 0; i < w * h; i++) {
    const j = i * 4
    const b1 = (img1[j] + img1[j + 1] + img1[j + 2]) / 3
    const b2 = (img2[j] + img2[j + 1] + img2[j + 2]) / 3
    const d = b1 - b2
    if (d > 3) {
      const x = i % w
      const y = Math.floor(i / w)
      px(x, y, [255, 255, 255], d)
    }
  }
  return imgA
}

/**
 * @description 手写图片页 PDF 组装器：每页一个 FlateDecode RGB 图片 XObject，内容流缩放
 *  铺满页面。绕开 pdfium 图片对象写入的构建缺陷，零依赖。
 */
function buildImagePdf(pages: Array<{ pw: number, ph: number, w: number, h: number, rgb: Uint8Array }>): Buffer {
  // 页 i（0 起）三对象：image=3+3i、content=4+3i、page=5+3i；1=Catalog、2=Pages
  const objects: Buffer[] = []
  objects.push(Buffer.from('<< /Type /Catalog /Pages 2 0 R >>'))
  const kids = pages.map((_, i) => `${5 + 3 * i} 0 R`).join(' ')
  objects.push(Buffer.from(`<< /Type /Pages /Kids [${kids}] /Count ${pages.length} >>`))
  pages.forEach(({ pw, ph, w, h, rgb }, i) => {
    const data = deflateSync(Buffer.from(rgb.buffer, rgb.byteOffset, rgb.length), { level: 6 })
    objects.push(Buffer.concat([
      Buffer.from(
        `<< /Type /XObject /Subtype /Image /Width ${w} /Height ${h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode /Length ${data.length} >>\nstream\n`,
      ),
      data,
      Buffer.from('\nendstream'),
    ]))
    const content = Buffer.from(`q ${pw} 0 0 ${ph} 0 0 cm /Im0 Do Q`)
    objects.push(Buffer.concat([
      Buffer.from(`<< /Length ${content.length} >>\nstream\n`),
      content,
      Buffer.from('\nendstream'),
    ]))
    objects.push(Buffer.from(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pw} ${ph}] /Resources << /XObject << /Im0 ${3 + 3 * i} 0 R >> >> /Contents ${4 + 3 * i} 0 R >>`,
    ))
  })
  const head = Buffer.from('%PDF-1.4\n')
  const offsets = [0]
  let pos = head.length
  const body: Buffer[] = []
  objects.forEach((objBytes, idx) => {
    offsets.push(pos)
    const segs = [
      Buffer.from(`${idx + 1} 0 obj\n`),
      objBytes,
      Buffer.from('\nendobj\n'),
    ]
    body.push(...segs)
    pos += segs.reduce((s, b) => s + b.length, 0)
  })
  const xrefPos = pos
  const count = objects.length + 1
  const xrefLines = ['xref', `0 ${count}`, '0000000000 65535 f ']
  for (let i = 1; i <= objects.length; i++) {
    xrefLines.push(`${String(offsets[i]).padStart(10, '0')} 00000 n `)
  }
  const trailer = Buffer.from(`trailer\n<< /Size ${count} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF`)
  return Buffer.concat([
    head,
    ...body,
    Buffer.from(`${xrefLines.join('\n')}\n`),
    trailer,
  ])
}
