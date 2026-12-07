/**
 * @description 版面检测工作进程（UtilityProcess 宿主）：整页渲染为模型输入图 + 版面模型推理 +
 * 统一类别解析，按 reqId 回报单页检测框。打开的文档和模型会话按进程缓存复用。
 */

import type { PdfiumFileDocument, PdfiumFileModule } from '@main/infra/pdfiumFile'
import type { OnnxInferenceDevice } from '@shared/lib/inferenceDevice'
import { createInferenceSession } from '@main/domains/extract/pipeline/session'
import { getPdfiumFileModule, openPdfiumFile } from '@main/infra/pdfiumFile'
import {
  normalizeOnnxGpuDeviceId,
  normalizeOnnxInferenceDevice,

} from '@shared/lib/inferenceDevice'
import { buildFeeds, LAYOUT_MODEL, parseDetections } from '@shared/lib/layoutModel'
import * as ort from 'onnxruntime-node'

/**
 * @description 宿主消息与检测请求载荷类型。
 */
type Msg = Record<string, unknown>

// utility 进程的宿主消息端口（Electron 未在 NodeJS.Process 主类型上声明，显式收窄）
const parentPort = (process as unknown as {
  parentPort: { postMessage: (msg: Msg) => void, on: (ev: 'message', cb: (e: { data: unknown }) => void) => void }
}).parentPort
/**
 * @description 向主进程回报消息（统一出口）。
 */
const post = (msg: Msg): void => parentPort.postMessage(msg)
let inferenceDevice: OnnxInferenceDevice = 'cpu'
let gpuDeviceId = 0

// 模型推理会话：同一路径只建一次
const sessions = new Map<string, ort.InferenceSession>()
/**
 * @description 取模型推理会话（同一路径只建一次）。
 */
async function getSession(modelPath: string, reqId: number): Promise<ort.InferenceSession> {
  const cached = sessions.get(modelPath)
  if (cached)
    return cached
  const session = await createInferenceSession(modelPath, inferenceDevice, gpuDeviceId, (reason) => {
    post({ reqId, type: 'warning', message: reason })
  })
  sessions.set(modelPath, session)
  return session
}

// 文档和文件句柄随 LRU 条目一起关闭。
const docCache = new Map<string, PdfiumFileDocument>()

/**
 * @description 取得可按需读盘的文档，并更新缓存访问顺序。
 */
function getDoc(P: PdfiumFileModule, pdfPath: string): PdfiumFileDocument {
  const hit = docCache.get(pdfPath)
  if (hit) {
    docCache.delete(pdfPath)
    docCache.set(pdfPath, hit)
    return hit
  }
  const entry = openPdfiumFile(P, pdfPath)
  docCache.set(pdfPath, entry)
  while (docCache.size > 2) {
    const oldest = docCache.keys().next().value
    if (oldest === undefined)
      break
    const evicted = docCache.get(oldest)
    docCache.delete(oldest)
    evicted?.close()
  }
  return entry
}

/**
 * @description pdfium 位图（BGRx）→ RGB 三通道。
 */
function bgrxToRgb(buf: Uint8Array): Uint8Array {
  const out = new Uint8Array((buf.length / 4) * 3)
  for (let i = 0, j = 0; i < buf.length; i += 4, j += 3) {
    out[j] = buf[i + 2]
    out[j + 1] = buf[i + 1]
    out[j + 2] = buf[i]
  }
  return out
}

/**
 * @description 按模型输入尺寸渲染，并在返回 RGB 前释放页面和位图句柄。
 */
function renderLayoutPage(P: PdfiumFileModule, pdfPath: string, page: number) {
  const source = getDoc(P, pdfPath)
  try {
    const pagePtr = P._FPDF_LoadPage(source.doc, page - 1)
    try {
      source.checkRead()
      if (!pagePtr)
        throw new Error(`页面加载失败 page=${page}`)
      const pageW = P._FPDF_GetPageWidth(pagePtr)
      const pageH = P._FPDF_GetPageHeight(pagePtr)
      const size = LAYOUT_MODEL.inputSize
      const bitmap = P._FPDFBitmap_Create(size, size, 0)
      if (!bitmap)
        throw new Error('无法分配版面检测位图')
      try {
        P._FPDFBitmap_FillRect(bitmap, 0, 0, size, size, 0xFFFFFFFF)
        P._FPDF_RenderPageBitmap(bitmap, pagePtr, 0, 0, size, size, 0, 0)
        source.checkRead()
        const buffer = new Uint8Array(P.HEAPU8.buffer, P._FPDFBitmap_GetBuffer(bitmap) >>> 0, size * size * 4)
        return {
          rgb: bgrxToRgb(buffer),
          pageW,
          pageH,
        }
      }
      finally {
        P._FPDFBitmap_Destroy(bitmap)
      }
    }
    finally {
      if (pagePtr)
        P._FPDF_ClosePage(pagePtr)
    }
  }
  catch (error) {
    docCache.delete(pdfPath)
    source.close()
    throw error
  }
}

/**
 * @description 推理单页版面并按页面坐标回传检测框。
 */
async function detectPage(reqId: number, pdfPath: string, page: number, modelPath: string): Promise<void> {
  const P = await getPdfiumFileModule()
  const ses = await getSession(modelPath, reqId)
  const { rgb, pageW, pageH } = renderLayoutPage(P, pdfPath, page)
  const results = await runModel(ses, buildFeeds(rgb, pageW, pageH))
  const det = findDetOutput(results).data as Float32Array
  // 掩码栈输出为三维张量，缺失时检测框不带 maskBBox。
  let mask: Float32Array | null = null
  for (const name of ses.outputNames) {
    const tensor = results[name]
    if (tensor.dims.length === 3)
      mask = tensor.data as Float32Array
  }
  const size = LAYOUT_MODEL.inputSize
  post({
    reqId,
    type: 'result',
    boxes: parseDetections(det, mask, pageH / size, pageW / size),
  })
}

/**
 * @description 构造 ONNX 输入张量并执行推理。
 */
function runModel(
  ses: ort.InferenceSession,
  feeds: Record<string, { data: Float32Array, dims: number[] }>,
): Promise<Record<string, ort.Tensor>> {
  const tensors: Record<string, ort.Tensor> = {}
  for (const [name, f] of Object.entries(feeds)) {
    tensors[name] = new ort.Tensor('float32', f.data, f.dims)
  }
  return ses.run(tensors)
}

/**
 * @description 找检测行输出张量（dims 2 维者；掩码栈 3 维、数量张量 1 维）。
 */
function findDetOutput(results: Record<string, ort.Tensor>): ort.Tensor {
  for (const t of Object.values(results)) {
    if (t.dims.length === 2)
      return t
  }
  throw new Error('模型输出缺少检测行张量')
}

parentPort.on('message', (e: { data: unknown }) => {
  const msg = e.data as Msg | null
  if (!msg)
    return
  if (msg.type !== 'run')
    return
  const reqId = Number(msg.reqId)
  inferenceDevice = normalizeOnnxInferenceDevice(msg.inferenceDevice)
  gpuDeviceId = normalizeOnnxGpuDeviceId(msg.gpuDeviceId)
  void detectPage(
    reqId,
    String(msg.pdfPath ?? ''),
    Number(msg.page ?? 1),
    String(msg.modelPath ?? ''),
  ).catch((err: unknown) => {
    post({
      reqId,
      type: 'error',
      message: err instanceof Error
        ? err.message
        : String(err),
    })
  })
})
