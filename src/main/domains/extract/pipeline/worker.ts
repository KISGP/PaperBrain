/**
 * @description 提取工作进程入口（UtilityProcess 宿主）：pdfium wasm 文本/裁剪 + onnxruntime-node
 * FormulaNet 识别 + grouping 纯函数分组 + 摘要与翻译块组装。
 * 主进程引擎经 postMessage 下发任务（{ type:"run", taskId, kind, ...载荷 }），本进程按
 * taskId 回报事件（progress/figure/done/error/result）；版面检测框不在本进程推理——
 * 逐页向主进程请求（needBoxes），由页面缓存或检测池供给。FormulaNet 会话按进程缓存。
 */

import type { FormulaRegion, RawItem } from '@main/domains/extract/pipeline/grouping'
import type { PdfiumRawModule } from '@main/infra/pdfiumText'
import type { OnnxInferenceDevice } from '@shared/lib/inferenceDevice'
import type { LayoutBox } from '@shared/lib/layoutModel'
import type { TranslateCharData, TranslatePageData, TranslatePageRange } from '@shared/types'
import { join } from 'node:path'
import { PDFiumLibrary } from '@hyzyla/pdfium'
import { assemblePageBlocks, clusterVisualLines } from '@main/domains/extract/pipeline/blocks'
import { isFormulasFont, isFormulaStartChar } from '@main/domains/extract/pipeline/formula'
import {
  ABSTRACT_CLS,
  ABSTRACT_SCORE_MIN,
  clusterLines,
  collectReferences,
  detectBands,

  groupFormulaRegions,
  groupInlineFormulaRegions,
  groupPage,

  RENDER_SCALE,
} from '@main/domains/extract/pipeline/grouping'
import { bgrxToRgba, encodePng } from '@main/domains/extract/pipeline/png'
import { createInferenceSession } from '@main/domains/extract/pipeline/session'
import { figureThumbName } from '@main/infra/paths'
import {
  normalizeOnnxGpuDeviceId,
  normalizeOnnxInferenceDevice,

} from '@shared/lib/inferenceDevice'
import { isBrokenCodepoint } from '@shared/lib/pdfiumChars'
import { mkdirSync, readFileSync, writeFileSync } from 'fs-extra'
import * as ort from 'onnxruntime-node'

/**
 * @description 宿主消息与任务载荷类型（主进程经 postMessage 下发）。
 */
type Msg = Record<string, unknown>
/**
 * @description figures 任务载荷（裁剪目录由主进程按附件键派生）。
 */
interface FiguresJob { pdfPath: string, figureDir: string, tableDir: string, outputs: string[] }
/**
 * @description 单页任务载荷（pageLayout 摘要检测）。
 */
interface PageLayoutJob { pdfPath: string }
/**
 * @description 公式任务载荷（FormulaNet 两段式解码资源路径；版面框走 needBoxes 供给）。
 */
interface FormulasJob {
  pdfPath: string
  encoderPath: string
  decoderPath: string
  decoderWithPastPath: string
  configPath: string
  generationConfigPath: string
  tokenizerPath: string
  tokenizerConfigPath: string
  cachedFormulas?: Array<{
    page: number
    kind: 'inline' | 'display'
    region: FormulaRegion
  }>
}
/**
 * @description 阅读窗点击位置的单条公式识别任务载荷。
 */
type FormulaAtJob = FormulasJob & { target: { page: number, region: FormulaRegion } }

// utility 进程的宿主消息端口（Electron 未在 NodeJS.Process 主类型上声明，显式收窄）
const parentPort = (process as unknown as {
  parentPort: { postMessage: (msg: Msg) => void, on: (ev: 'message', cb: (e: { data: unknown }) => void) => void }
}).parentPort
/**
 * @description 向主进程回报消息（事件与终态统一出口）。
 */
const post = (msg: Msg): void => parentPort.postMessage(msg)
let inferenceDevice: OnnxInferenceDevice = 'cpu'
let gpuDeviceId = 0

// 协作取消：主进程抢占时下发 {type:"cancel"}，任务循环在页边界轮询该标志，命中即回
// cancelled 退出（进程复用，不杀不重载模型）。
let cancelTaskId = 0
/**
 * @description 判定任务是否命中取消请求（页边界、公式候选框与逐 token 解码轮询点）。
 */
function isCancelled(taskId: number): boolean {
  return cancelTaskId === taskId
}

// pdfium wasm 原始模块：进程级单例（PDFium 非线程安全，宿主进程内仅此一处使用）。
// PDFiumLibrary.init() 返回包装实例，原始 emscripten 模块（_malloc/_FPDF_*/HEAP*）挂在实例 module 上。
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

// FormulaNet 推理会话：同一路径只建一次（版面检测不在本进程）
const sessions = new Map<string, ort.InferenceSession>()
/**
 * @description 取推理会话（同一路径只建一次，FormulaNet encoder/decoder 用）。
 */
async function getSession(modelPath: string, taskId: number): Promise<ort.InferenceSession> {
  const cached = sessions.get(modelPath)
  if (cached)
    return cached
  const session = await createInferenceSession(modelPath, inferenceDevice, gpuDeviceId, (reason) => {
    post({ taskId, type: 'warning', message: reason })
  })
  sessions.set(modelPath, session)
  return session
}

// 页框等待表：taskId → (page → 等待者)。needBoxes 发出后由主进程 boxes/boxesError 消息兑现。
const boxWaiters = new Map<number, Map<number, { resolve: (b: LayoutBox[]) => void, reject: (e: Error) => void }>>()

/**
 * @description 任务取消标记错误：页框等待或解码循环命中取消时，用于走取消结算而非失败结算。
 */
class TaskCancelled extends Error {}

/**
 * @description 请求当前任务某页的版面检测框：向主进程发 needBoxes，等框消息兑现
 *  （主进程缓存命中直回，缺页经检测池推理）。页级检测最终失败时 reject，任务整任务失败。
 */
function fetchBoxes(taskId: number, page: number): Promise<LayoutBox[]> {
  return new Promise((resolve, reject) => {
    let byPage = boxWaiters.get(taskId)
    if (!byPage) {
      byPage = new Map()
      boxWaiters.set(taskId, byPage)
    }
    byPage.set(page, { resolve, reject })
    post({ taskId, type: 'needBoxes', page })
  })
}

/**
 * @description 丢弃任务剩余的页框等待表（终态收尾；迟到回框无人消费）。
 */
function dropBoxWaiters(taskId: number): void {
  boxWaiters.delete(taskId)
}

/**
 * @description FormulaNet 自回归解码参数与 id 到 token 的映射。
 */
interface FormulaAssets {
  startTokenId: number
  eosTokenId: number
  forcedEosTokenId: number | null
  maxLength: number
  specialTokenIds: Set<number>
  tokensById: Map<number, string>
  cleanUpTokenizationSpaces: boolean
}

let formulaAssetsKey = ''
let formulaAssets: FormulaAssets | null = null

/**
 * @description 读取 FormulaNet 生成配置与 WordLevel tokenizer。
 */
function loadFormulaAssets(job: FormulasJob): FormulaAssets {
  const key = `${job.configPath}\n${job.generationConfigPath}\n${job.tokenizerPath}\n${job.tokenizerConfigPath}`
  if (formulaAssets && formulaAssetsKey === key)
    return formulaAssets
  const modelConfig = JSON.parse(readFileSync(job.configPath, 'utf8')) as {
    bos_token_id?: number
    eos_token_id?: number
    pad_token_id?: number
    decoder_start_token_id?: number
  }
  const generation = JSON.parse(readFileSync(job.generationConfigPath, 'utf8')) as {
    bos_token_id?: number
    eos_token_id?: number
    pad_token_id?: number
    decoder_start_token_id?: number
    forced_eos_token_id?: number
    max_length?: number
  }
  const tokenizer = JSON.parse(readFileSync(job.tokenizerPath, 'utf8')) as {
    model?: { type?: string, vocab?: Record<string, number> }
    added_tokens?: Array<{ id: number, special?: boolean }>
  }
  const tokenizerConfig = JSON.parse(readFileSync(job.tokenizerConfigPath, 'utf8')) as {
    clean_up_tokenization_spaces?: boolean
  }
  if (tokenizer.model?.type !== 'WordLevel' || !tokenizer.model.vocab) {
    throw new Error('FormulaNet tokenizer 格式不受支持')
  }
  const tokensById = new Map<number, string>()
  for (const [token, id] of Object.entries(tokenizer.model.vocab)) tokensById.set(id, token)
  const specialTokenIds = new Set(
    (tokenizer.added_tokens ?? []).filter(token => token.special).map(token => token.id),
  )
  const eosTokenId = generation.eos_token_id ?? modelConfig.eos_token_id
  if (eosTokenId == null)
    throw new Error('FormulaNet 缺少 eos_token_id')
  const startTokenId
    = generation.decoder_start_token_id
      ?? modelConfig.decoder_start_token_id
      ?? generation.bos_token_id
      ?? modelConfig.bos_token_id
      ?? 0
  for (const id of [generation.pad_token_id, modelConfig.pad_token_id, eosTokenId]) {
    if (id != null)
      specialTokenIds.add(id)
  }
  formulaAssets = {
    startTokenId,
    eosTokenId,
    forcedEosTokenId: generation.forced_eos_token_id ?? null,
    maxLength: Math.max(2, Math.min(2048, generation.max_length ?? 1024)),
    specialTokenIds,
    tokensById,
    cleanUpTokenizationSpaces: tokenizerConfig.clean_up_tokenization_spaces ?? true,
  }
  formulaAssetsKey = key
  return formulaAssets
}

/**
 * @description 把 PDFium 裁剪图灰度化、去白边、等比例缩放并补边为 FormulaNet 输入张量。
 */
function formulaImageTensor(rgba: Uint8Array, w: number, h: number): ort.Tensor {
  const source = new Uint8Array(w * h)
  const histogram = new Uint32Array(256)
  for (let i = 0; i < source.length; i++) {
    const p = i * 4
    const gray = Math.round(0.299 * rgba[p] + 0.587 * rgba[p + 1] + 0.114 * rgba[p + 2])
    source[i] = gray
    histogram[gray]++
  }
  let dark = 0
  let light = 0
  for (let i = 0; i < 256; i++) {
    if (i < 200)
      dark += histogram[i]
    else light += histogram[i]
  }
  if (dark >= light) {
    for (let i = 0; i < source.length; i++) source[i] = 255 - source[i]
  }
  let min = 255
  let max = 0
  for (const value of source) {
    min = Math.min(min, value)
    max = Math.max(max, value)
  }
  let x0 = 0
  let y0 = 0
  let x1 = w - 1
  let y1 = h - 1
  if (max !== min) {
    x0 = w
    y0 = h
    x1 = -1
    y1 = -1
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const normalized = ((source[y * w + x] - min) / (max - min)) * 255
        if (normalized >= 200)
          continue
        x0 = Math.min(x0, x)
        y0 = Math.min(y0, y)
        x1 = Math.max(x1, x)
        y1 = Math.max(y1, y)
      }
    }
    if (x1 < x0 || y1 < y0) {
      x0 = 0
      y0 = 0
      x1 = w - 1
      y1 = h - 1
    }
  }
  const cropW = x1 - x0 + 1
  const cropH = y1 - y0 + 1
  const scale = Math.min(384 / cropW, 384 / cropH)
  const resizedW = Math.max(1, Math.min(384, Math.round(cropW * scale)))
  const resizedH = Math.max(1, Math.min(384, Math.round(cropH * scale)))
  const padX = Math.floor((384 - resizedW) / 2)
  const padY = Math.floor((384 - resizedH) / 2)
  const grayCanvas = new Uint8Array(384 * 384)
  for (let y = 0; y < resizedH; y++) {
    const sy = y0 + ((y + 0.5) * cropH) / resizedH - 0.5
    const sy0 = Math.max(y0, Math.floor(sy))
    const sy1 = Math.min(y1, sy0 + 1)
    const fy = Math.max(0, sy - sy0)
    for (let x = 0; x < resizedW; x++) {
      const sx = x0 + ((x + 0.5) * cropW) / resizedW - 0.5
      const sx0 = Math.max(x0, Math.floor(sx))
      const sx1 = Math.min(x1, sx0 + 1)
      const fx = Math.max(0, sx - sx0)
      const a = source[sy0 * w + sx0] * (1 - fx) + source[sy0 * w + sx1] * fx
      const b = source[sy1 * w + sx0] * (1 - fx) + source[sy1 * w + sx1] * fx
      grayCanvas[(padY + y) * 384 + padX + x] = Math.round(a * (1 - fy) + b * fy)
    }
  }
  const plane = 384 * 384
  const data = new Float32Array(3 * plane)
  for (let i = 0; i < plane; i++) {
    const normalized = (grayCanvas[i] / 255 - 0.7931) / 0.1738
    data[i] = normalized
    data[plane + i] = normalized
    data[plane * 2 + i] = normalized
  }
  return new ort.Tensor('float32', data, [1, 3, 384, 384])
}

/**
 * @description 对公式图执行 FormulaNet 两段式 greedy 自回归解码，并在每步响应取消。
 * @param image 公式图预处理后的模型输入张量。
 * @param encoder FormulaNet 编码器会话。
 * @param decoder 首步解码器会话。
 * @param decoderWithPast 带 KV 缓存的后续解码器会话。
 * @param assets 公式模型的词表与解码参数。
 * @param taskId 任务 id，用于逐步检查取消请求。
 */
async function recognizeFormula(
  image: ort.Tensor,
  encoder: ort.InferenceSession,
  decoder: ort.InferenceSession,
  decoderWithPast: ort.InferenceSession,
  assets: FormulaAssets,
  taskId: number,
): Promise<string> {
  const encoded = await encoder.run({ pixel_values: image })
  const encoderStates = encoded.last_hidden_state
  if (!(encoderStates instanceof ort.Tensor))
    throw new TypeError('FormulaNet 编码器输出缺少 last_hidden_state')
  const cache = new Map<string, ort.Tensor>()
  const pastInputs = decoderWithPast.inputNames.filter(name => name.startsWith('past_key_values.'))
  const ids = [assets.startTokenId]
  for (let step = 0; step < assets.maxLength - 1; step++) {
    if (isCancelled(taskId))
      throw new TaskCancelled('任务已取消')
    const currentDecoder = step === 0
      ? decoder
      : decoderWithPast
    const feeds: Record<string, ort.Tensor> = {
      input_ids: new ort.Tensor(
        'int64',
        BigInt64Array.from(step === 0
          ? ids
          : [ids[ids.length - 1]], id => BigInt(id)),
        [
          1,
          step === 0
            ? ids.length
            : 1,
        ],
      ),
    }
    if (step === 0) {
      feeds.encoder_hidden_states = encoderStates
    }
    else {
      for (const inputName of pastInputs) {
        const previous = cache.get(inputName)
        if (!previous)
          throw new Error(`FormulaNet 解码器缺少 ${inputName} 缓存`)
        feeds[inputName] = previous
      }
    }
    const decoded = await currentDecoder.run(feeds)
    if (isCancelled(taskId))
      throw new TaskCancelled('任务已取消')
    const logits = decoded.logits
    if (!(logits instanceof ort.Tensor))
      throw new TypeError('FormulaNet 解码器输出缺少 logits')
    const vocabSize = Number(logits.dims[logits.dims.length - 1])
    const sequenceLength = Number(logits.dims[logits.dims.length - 2])
    const values = logits.data as Float32Array
    const offset = Math.max(0, sequenceLength - 1) * vocabSize
    let nextId = 0
    let best = Number.NEGATIVE_INFINITY
    for (let tokenId = 0; tokenId < vocabSize; tokenId++) {
      const value = values[offset + tokenId]
      if (value > best) {
        best = value
        nextId = tokenId
      }
    }
    if (step === assets.maxLength - 2 && assets.forcedEosTokenId != null) {
      nextId = assets.forcedEosTokenId
    }
    ids.push(nextId)
    if (nextId === assets.eosTokenId)
      break
    for (const outputName of currentDecoder.outputNames) {
      if (!outputName.startsWith('present.'))
        continue
      const inputName = outputName.replace('present.', 'past_key_values.')
      if (!pastInputs.includes(inputName))
        continue
      const nextCache = decoded[outputName]
      if (!(nextCache instanceof ort.Tensor))
        throw new TypeError(`FormulaNet 解码器缺少 ${outputName}`)
      cache.set(inputName, nextCache)
    }
  }
  const decoded = ids
    .filter(id => !assets.specialTokenIds.has(id))
    .map(id => assets.tokensById.get(id) ?? '')
    .join(' ')
  const cleaned = assets.cleanUpTokenizationSpaces
    ? cleanUpTokenization(decoded)
    : decoded
  return normalizeFormulaLatex(cleaned).trim()
}

/**
 * @description 拼接指定文本宏参数中由空格分隔的连续单字母。
 * @param latex FormulaNet 解码得到的 LaTeX 文本。
 * @returns 仅目标文本宏内字母串已拼接的 LaTeX 文本。
 * @remarks 仅处理 `\\mathrm`、`\\mathit`、`\\text` 与 `\\operatorname`；其他内容保持原样。
 */
function normalizeFormulaLatex(latex: string): string {
  const macroPattern = /\\(?:mathrm|mathit|text|operatorname)\*?/g
  const joinLetters = (text: string): string =>
    text.replace(
      /(^|[^A-Z])([A-Z](?:\s+[A-Z])+)(?=$|[^A-Z])/gi,
      (_match, prefix: string, letters: string) => `${prefix}${letters.replace(/\s+/g, '')}`,
    )
  let output = ''
  let copyFrom = 0
  let match: RegExpExecArray | null
  for (;;) {
    match = macroPattern.exec(latex)
    if (match === null)
      break
    let precedingSlashes = 0
    for (let i = match.index - 1; i >= 0 && latex[i] === '\\'; i--) precedingSlashes++
    if (precedingSlashes % 2 === 1)
      continue

    let open = macroPattern.lastIndex
    while (open < latex.length && /\s/.test(latex[open])) open++
    if (latex[open] !== '{')
      continue

    let depth = 0
    let close = -1
    for (let i = open; i < latex.length; i++) {
      const char = latex[i]
      if (char !== '{' && char !== '}')
        continue
      let precedingSlashes = 0
      for (let j = i - 1; j >= open && latex[j] === '\\'; j--) precedingSlashes++
      if (precedingSlashes % 2 === 1)
        continue
      if (char === '{') {
        depth++
      }
      else if (--depth === 0) {
        close = i
        break
      }
    }
    if (close < 0)
      continue

    output += `${latex.slice(copyFrom, open + 1)}${joinLetters(latex.slice(open + 1, close))}}`
    copyFrom = close + 1
    macroPattern.lastIndex = copyFrom
  }
  return copyFrom === 0
    ? latex
    : output + latex.slice(copyFrom)
}

/**
 * @description 按 Transformers tokenizer 的默认规则清理空格分词产生的标点间距。
 */
function cleanUpTokenization(text: string): string {
  return text
    .replace(/ \./g, '.')
    .replace(/ \?/g, '?')
    .replace(/ !/g, '!')
    .replace(/ ,/g, ',')
    .replace(/ ' /g, '\'')
    .replace(/ n't/g, 'n\'t')
    .replace(/ 'm/g, '\'m')
    .replace(/ 's/g, '\'s')
    .replace(/ 've/g, '\'ve')
    .replace(/ 're/g, '\'re')
}

/**
 * @description 行文本归一化：pdfium 字形→Unicode 映射失败回吐的字符（C0/DEL 控制、软连字符 U+00AD、U+FFFD、PUA）显示无字形渲染为方框，粘贴时不可见字符还会被下游剥除——行尾位替换为 "-"（行尾是断词连字符的唯一合理语义位），行中删除。
 */
function normalizeLineText(s: string): string {
  let out = ''
  for (let i = 0; i < s.length; i++) {
    const cp = s.charCodeAt(i)
    if (!isBrokenCodepoint(cp)) {
      out += s.charAt(i)
    }
    else if (i === s.length - 1) {
      out += '-'
    }
  }
  return out
}

/**
 * @description 文本行（FPDFText_GetRect 行框）→ RawItem（y 翻转为向下坐标系）。
 */
function textLines(
  P: PdfiumRawModule,
  textPage: number,
  pageH: number,
): RawItem[] {
  const rectCount = P._FPDFText_CountRects(textPage, 0, -1)
  const raw: RawItem[] = []
  const rp = P._malloc(32)
  try {
    for (let i = 0; i < rectCount; i++) {
      if (!P._FPDFText_GetRect(textPage, i, rp, rp + 8, rp + 16, rp + 24))
        continue
      const l = P.HEAPF64[rp >> 3]
      const t = P.HEAPF64[(rp + 8) >> 3]
      const r = P.HEAPF64[(rp + 16) >> 3]
      const b = P.HEAPF64[(rp + 24) >> 3]
      if (r <= l || t <= b)
        continue
      const h = t - b
      const yTop = pageH - t
      const yBot = pageH - b
      const yBase = yBot - h * 0.2
      const len = P._FPDFText_GetBoundedText(textPage, l, t, r, b, 0, 0)
      if (len <= 0)
        continue
      const bp = P._malloc(len * 2)
      try {
        P._FPDFText_GetBoundedText(textPage, l, t, r, b, bp, len)
        let text = ''
        for (let c = 0; c < len; c++) text += String.fromCharCode(P.HEAPU16[(bp >> 1) + c])
        const s = normalizeLineText(text.replace(/\s+/g, ' ').trim())
        if (!s)
          continue
        raw.push({
          x0: l,
          x1: r,
          yBase,
          yTop,
          yBot,
          text: s,
          chars: s.length,
        })
      }
      finally {
        P._free(bp)
      }
    }
  }
  finally {
    P._free(rp)
  }
  return raw
}

/**
 * @description 区域 8× 局部渲染 → PNG（负偏移窗口，对齐原 pdf.js offsetX/offsetY 裁剪语义）。
 */
function cropRegionPng(
  P: PdfiumRawModule,
  page: number,
  pageW: number,
  pageH: number,
  region: { x1: number, y1: number, x2: number, y2: number },
): { png: Buffer, cw: number, ch: number, rgba: Uint8Array } | null {
  const sx = Math.max(0, Math.round(region.x1 * RENDER_SCALE))
  const sy = Math.max(0, Math.round(region.y1 * RENDER_SCALE))
  const sw = Math.max(1, Math.round((region.x2 - region.x1) * RENDER_SCALE))
  const sh = Math.max(1, Math.round((region.y2 - region.y1) * RENDER_SCALE))
  const cw = Math.min(sw, Math.ceil(pageW * RENDER_SCALE) - sx)
  const ch = Math.min(sh, Math.ceil(pageH * RENDER_SCALE) - sy)
  if (cw <= 0 || ch <= 0)
    return null
  const cb = P._FPDFBitmap_Create(cw, ch, 0)
  try {
    P._FPDFBitmap_FillRect(cb, 0, 0, cw, ch, 0xFFFFFFFF)
    P._FPDF_RenderPageBitmap(cb, page, -sx, -sy, Math.ceil(pageW * RENDER_SCALE), Math.ceil(pageH * RENDER_SCALE), 0, 0)
    const buf = P._FPDFBitmap_GetBuffer(cb)
    const rgba = bgrxToRgba(new Uint8Array(P.HEAPU8.buffer, buf, cw * ch * 4).slice())
    return {
      png: encodePng(rgba, cw, ch),
      cw,
      ch,
      rgba,
    }
  }
  finally {
    P._FPDFBitmap_Destroy(cb)
  }
}

/**
 * @description 缩略图：宽 160 等比（盒式均值降采样，对齐生产 drawImage 缩放观感）。
 */
function downscaleRgba(rgba: Uint8Array, w: number, h: number, tw: number, th: number): Buffer {
  const out = new Uint8Array(tw * th * 4)
  for (let ty = 0; ty < th; ty++) {
    const sy0 = Math.floor(ty * h / th)
    const sy1 = Math.max(sy0 + 1, Math.floor((ty + 1) * h / th))
    for (let tx = 0; tx < tw; tx++) {
      const sx0 = Math.floor(tx * w / tw)
      const sx1 = Math.max(sx0 + 1, Math.floor((tx + 1) * w / tw))
      let r = 0
      let g = 0
      let b = 0
      let n = 0
      for (let y = sy0; y < sy1; y++) {
        for (let x = sx0; x < sx1; x++) {
          const i = (y * w + x) * 4
          r += rgba[i]
          g += rgba[i + 1]
          b += rgba[i + 2]
          n++
        }
      }
      const o = (ty * tw + tx) * 4
      out[o] = r / n
      out[o + 1] = g / n
      out[o + 2] = b / n
      out[o + 3] = 255
    }
  }
  return encodePng(out, tw, th)
}

/* ---------- figures：全文档扫描落盘 ---------- */

/**
 * @description pdfium 文档生命周期统一入口：读文件 → 内存装载 → 回调内消费 → 释放
 * （CloseDocument + _free + 页框等待者清理）。各类任务共用，漏释放只在单点排查。
 * @param pdfPath PDF 路径。
 * @param taskId 任务 id（结束清理其页框等待者）。
 * @param fn 消费回调：拿到模块句柄、文档指针与总页数。
 * @returns 回调返回值。
 */
async function withDocument<T>(
  pdfPath: string,
  taskId: number,
  fn: (P: PdfiumRawModule, doc: number, pageCount: number) => Promise<T>,
): Promise<T> {
  const P = await getPdfium()
  const bytes = readFileSync(pdfPath)
  const docPtr = P._malloc(bytes.length)
  new Uint8Array(P.HEAPU8.buffer, docPtr, bytes.length).set(bytes)
  let doc = 0
  try {
    doc = P._FPDF_LoadMemDocument(docPtr, bytes.length, 0)
    if (!doc)
      throw new Error(`PDF 打开失败 err=${P._FPDF_GetLastError()}`)
    return await fn(P, doc, P._FPDF_GetPageCount(doc))
  }
  finally {
    dropBoxWaiters(taskId)
    if (doc)
      P._FPDF_CloseDocument(doc)
    P._free(docPtr)
  }
}

/**
 * @description figures 任务：逐页向主进程取版面检测框 → 文本行/栏带/分组 → 区域 8× 裁剪
 *  PNG 与缩略图落盘 → 参考区切条，按 taskId 回报 progress/figure/reference 事件。
 * @remarks 协作取消：每页开头轮询取消标志，命中即回 cancelled（进程复用、不杀不重载模型）；outputs 缺省仅 figures。
 */
async function runFigures(taskId: number, job: FiguresJob): Promise<void> {
  await withDocument(job.pdfPath, taskId, async (P, doc, pageCount) => {
    let figures = 0
    let references = 0
    let figNum = 0
    let tabNum = 0
    const outputs = job.outputs && job.outputs.length
      ? job.outputs
      : ['figures']
    const wantFig = outputs.includes('figures')
    const wantRef = outputs.includes('reference')
    if (wantFig) {
      mkdirSync(job.figureDir, { recursive: true })
      mkdirSync(job.tableDir, { recursive: true })
    }
    const pageLoop = async (pi: number): Promise<boolean> => {
      // false = 已取消
      if (isCancelled(taskId))
        return false
      const boxes = await fetchBoxes(taskId, pi + 1)
      const page = P._FPDF_LoadPage(doc, pi)
      const pageW = P._FPDF_GetPageWidth(page)
      const pageH = P._FPDF_GetPageHeight(page)
      try {
        const textPage = P._FPDFText_LoadPage(page)
        try {
          const raw = textLines(P, textPage, pageH)
          const lines = clusterLines(raw, 6)
          const bands = detectBands(lines, pageW)
          if (wantFig) {
            const regions = groupPage(boxes, raw, lines, bands, pageW, pageH)
            for (const r of regions) {
              const crop = cropRegionPng(P, page, pageW, pageH, r)
              if (!crop)
                continue
              const kind = r.kind
              const num = kind === 'table'
                ? ++tabNum
                : ++figNum
              const file = `${kind}_${num}_p${pi + 1}.png`
              const dir = kind === 'table'
                ? job.tableDir
                : job.figureDir
              writeFileSync(join(dir, file), crop.png)
              // 缩略图：宽 160 等比（列表缩略格用，避免全分辨率解码）
              const tw = Math.min(160, crop.cw)
              const th = Math.max(1, Math.round((crop.ch * tw) / crop.cw))
              writeFileSync(join(dir, figureThumbName(file)), downscaleRgba(crop.rgba, crop.cw, crop.ch, tw, th))
              figures++
              post({
                taskId,
                type: 'figure',
                page: pi + 1,
                kind,
                num,
                caption: r.captionText || r.fallbackTitle,
                file,
              })
            }
          }
          if (wantRef) {
            for (const ref of collectReferences(boxes, lines, bands)) {
              references++
              post({
                taskId,
                type: 'reference',
                page: pi + 1,
                num: ref.num,
                raw: ref.raw,
              })
            }
          }
          post({
            taskId,
            type: 'progress',
            page: pi + 1,
            totalPages: pageCount,
            figures,
            references,
          })
        }
        finally {
          P._FPDFText_ClosePage(textPage)
        }
      }
      finally {
        P._FPDF_ClosePage(page)
      }
      return true
    }
    for (let pi = 0; pi < pageCount; pi++) {
      if (!(await pageLoop(pi))) {
        post({ taskId, type: 'cancelled' })
        return
      }
    }
    post({
      taskId,
      type: 'done',
      figures,
      references,
    })
  })
}

/* ---------- formulas：独立展示公式识别 ---------- */

/**
 * @description 公式任务：逐页向主进程取版面检测框，将相邻展示公式行聚块后裁剪识别为 LaTeX。
 */
async function runFormulas(taskId: number, job: FormulasJob): Promise<void> {
  const encoder = await getSession(job.encoderPath, taskId)
  const decoder = await getSession(job.decoderPath, taskId)
  const decoderWithPast = await getSession(job.decoderWithPastPath, taskId)
  const assets = loadFormulaAssets(job)
  await withDocument(job.pdfPath, taskId, async (P, doc, pageCount) => {
    let formulaCount = 0
    let candidateNum = 0 // 识别失败的候选区域仍占用编号
    let inlineCandidateNum = 0
    // 展示/行内两路共用同一识别流程：仅候选分组、cached kind 与编号正负不同
    const recognizeRegions = async (
      candidates: ReadonlyArray<{ x1: number, y1: number, x2: number, y2: number }>,
      kind: 'display' | 'inline',
      pi: number,
      page: number,
      pageW: number,
      pageH: number,
    ): Promise<boolean> => {
      // false = 已取消
      for (const candidate of candidates) {
        if (isCancelled(taskId))
          return false
        const num = kind === 'display'
          ? ++candidateNum
          : -(++inlineCandidateNum)
        const region = {
          x1: Math.max(0, candidate.x1),
          y1: Math.max(0, candidate.y1),
          x2: Math.min(pageW, candidate.x2),
          y2: Math.min(pageH, candidate.y2),
        }
        if (region.x2 <= region.x1 || region.y2 <= region.y1)
          continue
        if (
          job.cachedFormulas?.some(
            cached =>
              cached.kind === kind
              && cached.page === pi + 1
              && cached.region.x1 === region.x1
              && cached.region.y1 === region.y1
              && cached.region.x2 === region.x2
              && cached.region.y2 === region.y2,
          )
        ) {
          formulaCount++
          continue
        }
        const crop = cropRegionPng(P, page, pageW, pageH, region)
        if (!crop)
          continue
        const latex = await recognizeFormula(
          formulaImageTensor(crop.rgba, crop.cw, crop.ch),
          encoder,
          decoder,
          decoderWithPast,
          assets,
          taskId,
        )
        if (!latex)
          continue
        formulaCount++
        post({
          taskId,
          type: 'formula',
          page: pi + 1,
          num,
          latex,
          region,
        })
      }
      return true
    }
    for (let pi = 0; pi < pageCount; pi++) {
      if (isCancelled(taskId)) {
        post({ taskId, type: 'cancelled' })
        return
      }
      const boxes = await fetchBoxes(taskId, pi + 1)
      const page = P._FPDF_LoadPage(doc, pi)
      try {
        const pageW = P._FPDF_GetPageWidth(page)
        const pageH = P._FPDF_GetPageHeight(page)
        if (!(await recognizeRegions(groupFormulaRegions(boxes), 'display', pi, page, pageW, pageH))) {
          post({ taskId, type: 'cancelled' })
          return
        }
        if (!(await recognizeRegions(groupInlineFormulaRegions(boxes), 'inline', pi, page, pageW, pageH))) {
          post({ taskId, type: 'cancelled' })
          return
        }
        post({
          taskId,
          type: 'formula-progress',
          page: pi + 1,
          totalPages: pageCount,
          formulas: formulaCount,
        })
      }
      finally {
        P._FPDF_ClosePage(page)
      }
    }
    post({ taskId, type: 'done', formulas: formulaCount })
  })
}

/**
 * @description 识别主进程定位的单条展示公式区域。
 */
async function runFormulaAt(taskId: number, job: FormulaAtJob): Promise<void> {
  await withDocument(job.pdfPath, taskId, async (P, doc, pageCount) => {
    if (!Number.isInteger(job.target.page) || job.target.page < 1 || job.target.page > pageCount) {
      throw new Error('页码超出 PDF 范围')
    }
    if (
      ![
        job.target.region.x1,
        job.target.region.y1,
        job.target.region.x2,
        job.target.region.y2,
      ].every(Number.isFinite)
      || job.target.region.x1 < 0
      || job.target.region.y1 < 0
      || job.target.region.x2 <= job.target.region.x1
      || job.target.region.y2 <= job.target.region.y1
    ) {
      throw new Error('点击位置无效')
    }
    if (isCancelled(taskId)) {
      post({ taskId, type: 'cancelled' })
      return
    }
    const page = P._FPDF_LoadPage(doc, job.target.page - 1)
    try {
      const pageW = P._FPDF_GetPageWidth(page)
      const pageH = P._FPDF_GetPageHeight(page)
      const region = {
        x1: Math.max(0, job.target.region.x1),
        y1: Math.max(0, job.target.region.y1),
        x2: Math.min(pageW, job.target.region.x2),
        y2: Math.min(pageH, job.target.region.y2),
      }
      if (region.x2 <= region.x1 || region.y2 <= region.y1 || isCancelled(taskId)) {
        post({ taskId, type: 'done', formulas: 0 })
        return
      }
      const crop = cropRegionPng(P, page, pageW, pageH, region)
      if (!crop) {
        post({ taskId, type: 'done', formulas: 0 })
        return
      }
      const encoder = await getSession(job.encoderPath, taskId)
      const decoder = await getSession(job.decoderPath, taskId)
      const decoderWithPast = await getSession(job.decoderWithPastPath, taskId)
      const assets = loadFormulaAssets(job)
      const latex = await recognizeFormula(
        formulaImageTensor(crop.rgba, crop.cw, crop.ch),
        encoder,
        decoder,
        decoderWithPast,
        assets,
        taskId,
      )
      if (latex) {
        post({
          taskId,
          type: 'formula',
          page: job.target.page,
          num: 1,
          latex,
          region,
        })
      }
      post({
        taskId,
        type: 'done',
        formulas: latex ? 1 : 0,
      })
    }
    finally {
      P._FPDF_ClosePage(page)
    }
  })
}

/* ---------- translateDetect：翻译检测（块框+字符+视觉行组装回传） ---------- */

/**
 * @description 全页字符数据：GetCharBox/GetUnicode/GetFontSize/GetFontInfo 确定性链路。空格字形盒可退化（宽/高 0）保留位置语义；倒置垃圾盒（个别连字符字形）只能丢弃。
 */
function translatePageChars(
  P: PdfiumRawModule,
  textPage: number,
  pageH: number,
  fontCache: Map<string, boolean>,
): TranslateCharData[] {
  const count = P._FPDFText_CountChars(textPage)
  const bp = P._malloc(32)
  const np = P._malloc(256)
  const chars: TranslateCharData[] = []
  try {
    for (let i = 0; i < count; i++) {
      if (!P._FPDFText_GetCharBox(textPage, i, bp, bp + 8, bp + 16, bp + 24))
        continue
      // GetCharBox 输出指针顺序 = left, right, bottom, top（t/b 为 PDF 坐标 y-up）
      const l = P.HEAPF64[bp >> 3]
      const r = P.HEAPF64[(bp + 8) >> 3]
      const b = P.HEAPF64[(bp + 16) >> 3]
      const t = P.HEAPF64[(bp + 24) >> 3]
      const cp0 = P._FPDFText_GetUnicode(textPage, i)
      const degenerate = r === l || t === b
      if (r < l || t < b || (degenerate && cp0 !== 0x20))
        continue
      const u
        = cp0 > 0 && cp0 !== 0xFFFD && !(cp0 >= 0xE000 && cp0 <= 0xF8FF) && !(cp0 <= 0x1F && cp0 !== 0x09)
          ? String.fromCodePoint(cp0)
          : ''
      let fontName = ''
      const nlen = P._FPDFText_GetFontInfo(textPage, i, np, 256, 0)
      if (nlen > 0 && nlen < 256) {
        let s = ''
        for (let k = 0; k < nlen; k++) s += String.fromCharCode(P.HEAPU8[np + k])
        fontName = s.replace(/\0.*$/, '')
      }
      const size = P._FPDFText_GetFontSize(textPage, i)
      const fontFormula = isFormulasFont(fontName, fontCache)
      chars.push({
        idx: i,
        cx: (l + r) / 2,
        cy: pageH - (t + b) / 2,
        size: size > 1 && size < 72
          ? size
          : 0,
        u,
        fontFormula,
        formula: fontFormula || isFormulaStartChar(u, fontFormula),
      })
    }
  }
  finally {
    P._free(bp)
    P._free(np)
  }
  return chars
}

/**
 * @description 运行段矩形（FPDFText_GetRect 字体切换段；y 向下）——视觉行聚类输入。
 */
function translateRunRects(
  P: PdfiumRawModule,
  textPage: number,
  pageH: number,
): Array<{ x0: number, x1: number, yTop: number, yBot: number }> {
  const rectCount = P._FPDFText_CountRects(textPage, 0, -1)
  const raw: Array<{ x0: number, x1: number, yTop: number, yBot: number }> = []
  const rp = P._malloc(32)
  try {
    for (let i = 0; i < rectCount; i++) {
      if (!P._FPDFText_GetRect(textPage, i, rp, rp + 8, rp + 16, rp + 24))
        continue
      const l = P.HEAPF64[rp >> 3]
      const t = P.HEAPF64[(rp + 8) >> 3]
      const r = P.HEAPF64[(rp + 16) >> 3]
      const b = P.HEAPF64[(rp + 24) >> 3]
      if (r <= l || t <= b)
        continue
      raw.push({
        x0: l,
        x1: r,
        yTop: pageH - t,
        yBot: pageH - b,
      })
    }
  }
  finally {
    P._free(rp)
  }
  return raw
}

/**
 * @description 翻译检测任务：选中页取检测框并组装文本块，未选页只回传尺寸以保留原 PDF 页面位置。
 * @param taskId 提取任务 id。
 * @param job PDF 路径与可选的一基页码范围。
 */
async function runTranslateDetect(
  taskId: number,
  job: { pdfPath: string, pageRanges?: TranslatePageRange[] },
): Promise<void> {
  await withDocument(job.pdfPath, taskId, async (P, doc, pageCount) => {
    if (job.pageRanges !== undefined) {
      if (!Array.isArray(job.pageRanges) || job.pageRanges.length === 0) {
        throw new Error('页码范围无效')
      }
      for (const range of job.pageRanges) {
        if (
          !Number.isSafeInteger(range?.from)
          || !Number.isSafeInteger(range?.to)
          || range.from < 1
          || range.to < range.from
        ) {
          throw new Error('页码范围无效')
        }
        if (range.to > pageCount)
          throw new Error(`页码范围超出 PDF 实际页数（共 ${pageCount} 页）`)
      }
    }
    const fontCache = new Map<string, boolean>()
    const pages: TranslatePageData[] = []
    for (let pi = 0; pi < pageCount; pi++) {
      if (isCancelled(taskId)) {
        post({ taskId, type: 'cancelled' })
        return
      }
      const page = P._FPDF_LoadPage(doc, pi)
      try {
        const pageW = P._FPDF_GetPageWidth(page)
        const pageH = P._FPDF_GetPageHeight(page)
        const selected
          = job.pageRanges === undefined
            || job.pageRanges.some(range => pi + 1 >= range.from && pi + 1 <= range.to)
        if (!selected) {
          pages.push({ pageW, pageH, blocks: [] })
          post({
            taskId,
            type: 'progress',
            page: pi + 1,
            totalPages: pageCount,
          })
          continue
        }
        const boxes = await fetchBoxes(taskId, pi + 1)
        const textPage = P._FPDFText_LoadPage(page)
        let rects: Array<{ x0: number, x1: number, yTop: number, yBot: number }>
        let chars: TranslateCharData[]
        try {
          rects = translateRunRects(P, textPage, pageH)
          chars = translatePageChars(P, textPage, pageH, fontCache)
        }
        finally {
          P._FPDFText_ClosePage(textPage)
        }
        const blocks = assemblePageBlocks(rects, chars, boxes, pageW, pageH)
        if (process.env.PB_DEBUG_TEXT) {
          const vlines = clusterVisualLines(rects)
          const withU = chars.filter(c => c.u).length
          const formulaN = chars.filter(c => c.formula).length
          const sample = blocks
            .slice(0, 3)
            .map(b => `${b.clsName}@${Math.round(b.y1)} x${Math.round(b.x1)}-${Math.round(b.x2)} "${b.text.slice(0, 40)}"`)
            .join(' | ')
          const lineSample = vlines
            .slice(0, 5)
            .map(l => `y${l.yTop.toFixed(0)}-${l.yBot.toFixed(0)} x${l.x0.toFixed(0)}-${l.x1.toFixed(0)}`)
            .join(' | ')
          post({
            taskId,
            type: 'progress',
            page: pi + 1,
            totalPages: pageCount,
            debug: `rects=${rects.length} chars=${chars.length}(u=${withU},f=${formulaN}) lines=${vlines.length} blocks=${blocks.length} | ${lineSample} | ${sample}`,
          })
        }
        pages.push({ pageW, pageH, blocks })
        post({
          taskId,
          type: 'progress',
          page: pi + 1,
          totalPages: pageCount,
        })
      }
      finally {
        P._FPDF_ClosePage(page)
      }
    }
    post({ taskId, type: 'result', pages })
  })
}

/* ---------- pageLayout：摘要提取 ---------- */

/**
 * @description 摘要扫描页数上限：摘要必在文档头部（封面页论文也在前几页），限内找不到
 *  即返回空；页框走缓存，上限内每页只真实检测一次。
 */
const ABSTRACT_SCAN_PAGES = 8

/**
 * @description pageLayout 任务：逐页向主进程取检测框（走页缓存），找到 abstract 检测框
 *  的页即提取——框直接给出摘要位置，取行中心落在框内的文本层行按 y 序拼接（行尾连字符
 *  直连），多框按 y 排序依次拼接。全册（上限内）无摘要框返回空串。
 */
async function detectAbstract(taskId: number, job: PageLayoutJob): Promise<void> {
  await withDocument(job.pdfPath, taskId, async (P, doc, totalPageCount) => {
    const pageCount = Math.min(totalPageCount, ABSTRACT_SCAN_PAGES)
    const hyphenTailRe = /[-\u2010\u2011]$/
    let abstract = ''
    for (let pi = 1; pi <= pageCount; pi++) {
      if (isCancelled(taskId)) {
        post({ taskId, type: 'cancelled' })
        return
      }
      const boxes = await fetchBoxes(taskId, pi)
      const cands = boxes
        .filter(b => b.cls === ABSTRACT_CLS && b.score >= ABSTRACT_SCORE_MIN)
        .sort((a, b) => a.y1 - b.y1)
      if (!cands.length)
        continue
      // 找到摘要页：取框内文本层行拼接
      const page = P._FPDF_LoadPage(doc, pi - 1)
      try {
        const pageH = P._FPDF_GetPageHeight(page)
        const textPage = P._FPDFText_LoadPage(page)
        let raw: RawItem[]
        try {
          raw = textLines(P, textPage, pageH)
        }
        finally {
          P._FPDFText_ClosePage(textPage)
        }
        const lines = clusterLines(raw, 6)
        const parts: string[] = []
        for (const box of cands) {
          const inBox = lines
            .filter((l) => {
              const cx = (l.x0 + l.x1) / 2
              const cy = (l.yTop + l.yBot) / 2
              return cx >= box.x1 && cx <= box.x2 && cy >= box.y1 && cy <= box.y2
            })
            .sort((a, b) => a.yBase - b.yBase || a.x0 - b.x0)
          let joined = ''
          for (const l of inBox) {
            if (!joined) {
              joined = l.text
            }
            else if (hyphenTailRe.test(joined)) {
              joined = joined.slice(0, -1) + l.text
            }
            else {
              joined += ` ${l.text}`
            }
          }
          if (joined)
            parts.push(joined)
        }
        abstract = parts
          .join(' ')
          .replace(/\s+/g, ' ')
          .trim()
          .replace(/^abstract\b[\s:.]*/i, '')
          .slice(0, 3000)
      }
      finally {
        P._FPDF_ClosePage(page)
      }
      break
    }
    post({ taskId, type: 'result', abstract })
  })
}

/* ---------- 任务入口 ---------- */

parentPort.on('message', (e: { data: unknown }) => {
  const msg = e.data as Msg | null
  if (!msg)
    return
  const taskId = Number(msg.taskId)
  if (msg.type === 'cancel') {
    cancelTaskId = taskId
    // 等待中的页框请求立即打断唤醒任务循环，让其走取消结算（进程保持复用，
    // 不必等协作取消超时强杀兜底）
    const byPage = boxWaiters.get(taskId)
    if (byPage) {
      for (const waiter of byPage.values()) waiter.reject(new TaskCancelled('任务已取消'))
      byPage.clear()
    }
    return
  }
  if (msg.type === 'boxes' || msg.type === 'boxesError') {
    const waiter = boxWaiters.get(taskId)?.get(Number(msg.page))
    if (waiter) {
      boxWaiters.get(taskId)?.delete(Number(msg.page))
      if (msg.type === 'boxes')
        waiter.resolve((msg.boxes ?? []) as LayoutBox[])
      else waiter.reject(new Error(String(msg.message ?? '页面检测失败')))
    }
    return
  }
  if (msg.type !== 'run')
    return
  inferenceDevice = normalizeOnnxInferenceDevice(msg.inferenceDevice)
  gpuDeviceId = normalizeOnnxGpuDeviceId(msg.gpuDeviceId)
  cancelTaskId = 0
  const kind = String(msg.kind ?? 'figures')
  const targetRegion = (msg.targetRegion ?? {}) as Record<string, unknown>
  const pdfPath = String(msg.pdfPath ?? '')
  const formulaJob = {
    pdfPath,
    encoderPath: String(msg.encoderPath ?? ''),
    decoderPath: String(msg.decoderPath ?? ''),
    decoderWithPastPath: String(msg.decoderWithPastPath ?? ''),
    configPath: String(msg.configPath ?? ''),
    generationConfigPath: String(msg.generationConfigPath ?? ''),
    tokenizerPath: String(msg.tokenizerPath ?? ''),
    tokenizerConfigPath: String(msg.tokenizerConfigPath ?? ''),
  }
  const run = async (): Promise<void> => {
    if (kind === 'pageLayout')
      return detectAbstract(taskId, { pdfPath })
    if (kind === 'translateDetect' || kind === 'outline') {
      return runTranslateDetect(taskId, {
        pdfPath,
        pageRanges:
          kind === 'translateDetect' && msg.pageRanges !== undefined
            ? Array.isArray(msg.pageRanges)
              ? (msg.pageRanges as TranslatePageRange[])
              : []
            : undefined,
      })
    }
    if (kind === 'formulaAt') {
      return runFormulaAt(taskId, {
        ...formulaJob,
        target: {
          page: Number(msg.targetPage),
          region: {
            x1: Number(targetRegion.x1),
            y1: Number(targetRegion.y1),
            x2: Number(targetRegion.x2),
            y2: Number(targetRegion.y2),
          },
        },
      })
    }
    if (kind === 'formulas') {
      return runFormulas(taskId, {
        ...formulaJob,
        cachedFormulas: Array.isArray(msg.cachedFormulas)
          ? (msg.cachedFormulas as FormulasJob['cachedFormulas'])
          : undefined,
      })
    }
    return runFigures(taskId, {
      pdfPath,
      figureDir: String(msg.figureDir ?? ''),
      tableDir: String(msg.tableDir ?? ''),
      outputs: Array.isArray(msg.outputs)
        ? (msg.outputs as string[])
        : ['figures'],
    })
  }
  void run().catch((err: unknown) => {
    // 页框等待被打断的取消走 cancelled 结算（抢占回队语义）；失败一律回报 error+message
    // （检测类任务由引擎降级为 null 结果并记 failed 真因，与「跑通但未检出」的正常空结果严格区分）
    if (err instanceof TaskCancelled && isCancelled(taskId)) {
      post({ taskId, type: 'cancelled' })
      return
    }
    const message = err instanceof Error
      ? err.message
      : String(err)
    post({ taskId, type: 'error', message })
  })
})
