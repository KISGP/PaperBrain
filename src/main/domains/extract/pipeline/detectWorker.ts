import type { OnnxInferenceDevice } from '@shared/lib/inferenceDevice'
import type { PdfiumRawModule } from '../../../infra/pdfiumText'
import { PDFiumLibrary } from '@hyzyla/pdfium'
import {
  normalizeOnnxGpuDeviceId,
  normalizeOnnxInferenceDevice,

} from '@shared/lib/inferenceDevice'
import { buildFeeds, LAYOUT_MODEL, parseDetections } from '@shared/lib/layoutModel'
// 版面检测工作进程（UtilityProcess 宿主）：整页渲染为模型输入图 + 版面模型推理 +
// 统一类别解析，按 reqId 回报单页检测框。文档按进程缓存复用（同附件多页请求不重复
// 读字节）；模型会话进程级单例。调度与缓存写入在主进程检测池（detectPool.ts）。
import { readFileSync } from 'fs-extra'
import * as ort from 'onnxruntime-node'
import { createInferenceSession } from './session'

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

// pdfium wasm 原始模块：进程级单例（PDFium 非线程安全，宿主进程内仅此一处使用）
let pdfiumModule: PdfiumRawModule | null = null
/**
 * @description 取 pdfium wasm 原始模块（进程级单例）。
 */
async function getPdfium(): Promise<PdfiumRawModule> {
  if (!pdfiumModule) {
    const lib = await PDFiumLibrary.init()
    pdfiumModule = (lib as unknown as { module: PdfiumRawModule }).module
  }
  return pdfiumModule
}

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

/**
 * @description 进程内缓存的打开文档（字节内存 + 文档句柄须同生命周期）。
 */
interface CachedDoc { bytes: Buffer, docPtr: number, doc: number }
// 同进程最多保留 2 份打开文档（LRU；大 PDF 字节 + 文档结构内存可观）
const docCache = new Map<string, CachedDoc>()

/**
 * @description 取打开文档（缓存未命中时读字节并加载）。
 */
async function getDoc(pdfPath: string): Promise<CachedDoc> {
  const hit = docCache.get(pdfPath)
  if (hit) {
    docCache.delete(pdfPath)
    docCache.set(pdfPath, hit)
    return hit
  }
  const P = await getPdfium()
  const bytes = readFileSync(pdfPath)
  const docPtr = P._malloc(bytes.length)
  new Uint8Array(P.HEAPU8.buffer, docPtr, bytes.length).set(bytes)
  const doc = P._FPDF_LoadMemDocument(docPtr, bytes.length, 0)
  if (!doc) {
    P._free(docPtr)
    throw new Error(`PDF 打开失败 err=${P._FPDF_GetLastError()}`)
  }
  const entry: CachedDoc = { bytes, docPtr, doc }
  docCache.set(pdfPath, entry)
  while (docCache.size > 2) {
    const oldest = docCache.keys().next().value
    if (oldest === undefined)
      break
    closeDoc(docCache.get(oldest))
    docCache.delete(oldest)
  }
  return entry
}

/**
 * @description 关闭文档并释放字节内存。
 */
function closeDoc(entry: CachedDoc | undefined): void {
  if (!entry)
    return
  const P = pdfiumModule
  if (!P)
    return
  P._FPDF_CloseDocument(entry.doc)
  P._free(entry.docPtr)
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
 * @description 单页检测：按模型定义的目标尺寸直接渲染位图，构造输入张量推理后解析为
 *  统一类别检测框（页面坐标，含掩码外接框）。
 */
async function detectPage(reqId: number, pdfPath: string, page: number, modelPath: string): Promise<void> {
  const P = await getPdfium()
  const ses = await getSession(modelPath, reqId)
  const { doc } = await getDoc(pdfPath)
  const pageIndex = page - 1
  const pagePtr = P._FPDF_LoadPage(doc, pageIndex)
  if (!pagePtr)
    throw new Error(`页面加载失败 page=${page}`)
  try {
    const pageW = P._FPDF_GetPageWidth(pagePtr)
    const pageH = P._FPDF_GetPageHeight(pagePtr)
    const S = LAYOUT_MODEL.inputSize
    const bitmap = P._FPDFBitmap_Create(S, S, 0)
    let det: Float32Array
    let mask: Float32Array | null = null
    try {
      P._FPDFBitmap_FillRect(bitmap, 0, 0, S, S, 0xFFFFFFFF)
      P._FPDF_RenderPageBitmap(bitmap, pagePtr, 0, 0, S, S, 0, 0)
      const rgb = bgrxToRgb(new Uint8Array(P.HEAPU8.buffer, P._FPDFBitmap_GetBuffer(bitmap), S * S * 4).slice())
      const results = await runModel(ses, buildFeeds(rgb, pageW, pageH))
      det = findDetOutput(results).data as Float32Array
      // 掩码栈输出（3 维 [N,200,200]）；缺失时框不带 maskBBox
      for (const nm of ses.outputNames) {
        const t = results[nm]
        if (t.dims.length === 3)
          mask = t.data as Float32Array
      }
    }
    finally {
      P._FPDFBitmap_Destroy(bitmap)
    }
    post({
      reqId,
      type: 'result',
      boxes: parseDetections(det, mask, pageH / S, pageW / S),
    })
  }
  finally {
    P._FPDF_ClosePage(pagePtr)
  }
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
