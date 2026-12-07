/**
 * @description LLM 客户端（OpenAI 兼容 chat/completions，非流式 JSON）：主进程内建 fetch，
 * 限流退避/取消（AbortSignal）自管；块级批翻译与占位符还原。
 * 失败分类：仅 429 指数退避自动重试；其余一切失败（形状不符/网络错/超时/审查）不重试，
 * 由调用方整页保原文交用户决定（缓存断点续翻）。
 */

import type { TranslateSpan } from '@shared/types'
import { appFetch } from '@main/infra/proxy'

export interface TranslateLlmConfig {
  baseUrl: string
  key: string
  model: string
}

export interface TranslateLlmItem { text: string, ctx: string }

export const TRANSLATE_PROMPT_VER = 3

const ROLE_BLOCK
  = 'You are a professional Simplified Chinese native translator who needs to fluently translate text into Simplified Chinese.\n\nFollow all rules strictly.'

/**
 * @description LLM 端点返回非 2xx 的错误（status 供 429 限流重试判定）。
 */
export class LlmStatusError extends Error {
  /** HTTP 状态码 */
  readonly status: number

  /**
   * @description LLM 网关非 2xx 错误（保留状态码供上层重试判定）。
   * @param status HTTP 状态码。
   * @param body 响应体（截断进 message）。
   */
  constructor(status: number, body: string) {
    super(`HTTP ${status}: ${body.slice(0, 200)}`)
    this.status = status
  }
}

/**
 * @description 429 限流自动重试上限（指数退避；对齐 BabelDOC tenacity 形态并按桌面交互场景收敛次数）。
 */
const RATE_LIMIT_MAX_ATTEMPTS = 5
/**
 * @description 429 退避起步间隔（毫秒）。
 */
const RATE_LIMIT_BASE_MS = 1_000
/**
 * @description 429 退避封顶间隔（毫秒）。
 */
const RATE_LIMIT_MAX_MS = 15_000

/**
 * @description 判断错误是否为 429 限流——唯一自动重试的错误类别。
 */
function isRateLimited(err: unknown): boolean {
  return err instanceof LlmStatusError && err.status === 429
}

/**
 * @description 第 attempt 次重试（1 起）前的等待毫秒：指数退避并封顶。
 */
function retryDelayMs(attempt: number): number {
  return Math.min(RATE_LIMIT_BASE_MS * 2 ** (attempt - 1), RATE_LIMIT_MAX_MS)
}

/**
 * @description 可中止等待：等待期间 signal 触发中止时抛出中止原因。
 */
async function sleepMs(ms: number, signal: AbortSignal): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    function onAbort(): void {
      clearTimeout(timer)
      reject(signal.reason instanceof Error
        ? signal.reason
        : new Error('翻译已取消'))
    }
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

const SYS_PROMPT = `${ROLE_BLOCK}

## Rules

1. Translate ALL human-readable content into Simplified Chinese.
2. Do NOT translate or alter placeholders: {v1}, {v2}, {v3}. Keep them exactly as-is, in the same order.
3. Keep numbers, citation marks (e.g., [7], Fig. 1, Table 2), and units unchanged.
4. Model names, method names, and dataset names stay in English.

## Output

Output ONLY a valid JSON array of strings, with the same length and order as the input array. Each element is the translation of the corresponding input paragraph. No explanations, no backticks, no extra text.`

/**
 * @description 命令行/配置容错：剥 LLM 输出的 markdown 代码围栏。
 */
function stripFences(content: string): string {
  return content.replace(/^```(?:json)?\s*/i, '').replace(/\s*```\s*$/, '').trim()
}

/**
 * @description 解析模型返回的 JSON 数组（单个对象包装为单元素数组）；整体解析失败时按
 *   JSONL 逐行收集（部分模型对数组指令逐行输出对象），任一行不可解析则返回 null。
 */
function parseJsonArray(content: string): unknown[] | null {
  try {
    const v = JSON.parse(content) as unknown
    return Array.isArray(v)
      ? (v as unknown[])
      : [v]
  }
  catch {
    const lines = content
      .split('\n')
      .map(l => l.trim())
      .filter(Boolean)
    if (lines.length <= 1)
      return null
    const out: unknown[] = []
    for (const line of lines) {
      try {
        out.push(JSON.parse(line))
      }
      catch {
        return null
      }
    }
    return out
  }
}

/**
 * @description 单次 chat/completions 调用（调用方负责重试）。
 * @param cfg API 配置（baseUrl 以 / 结尾已归一）。
 * @param system system 消息内容。
 * @param user user 消息内容。
 * @param signal 取消信号（编排级 AbortController）。
 * @returns 模型文本输出。
 */
export async function llmCall(cfg: TranslateLlmConfig, system: string, user: string, signal: AbortSignal): Promise<string> {
  const res = await appFetch(`${cfg.baseUrl}/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${cfg.key}` },
    body: JSON.stringify({
      model: cfg.model,
      temperature: 0.2,
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: user },
      ],
    }),
    signal,
  })
  if (!res.ok)
    throw new LlmStatusError(res.status, await res.text())
  const data = (await res.json()) as { choices?: Array<{ message?: { content?: unknown } }> }
  return stripFences(String(data?.choices?.[0]?.message?.content ?? ''))
}

/**
 * @description 页级批翻译：items 等长返回译文数组。仅 429 限流走指数退避自动重试（上限 5 次）。
 *   形状不符等其余失败不重试，返回 null（整页保原文）。
 * @param cfg LLM 服务配置。
 * @param items 待翻译文本块及其上下文。
 * @param glossaryMd 术语表 markdown（非空时注入 user 前部）。
 * @param signal 取消信号。
 * @param strict 严格模式（划词）：失败原因上抛而非返回 null，UI 才能区分 401/网络错与空结果。
 * @returns 取消/中止信号触发时抛出中止原因；非 strict 失败返回 null。
 */
export async function translateBatch(
  cfg: TranslateLlmConfig,
  items: TranslateLlmItem[],
  glossaryMd: string,
  signal: AbortSignal,
  strict = false,
): Promise<string[] | null> {
  const user
    = (glossaryMd
      ? `${glossaryMd}\n\n`
      : '')
    + JSON.stringify(items.map(it => ({ text: it.text, ctx: it.ctx || undefined })))
  for (let attempt = 0; ;) {
    try {
      const content = await llmCall(cfg, SYS_PROMPT, user, signal)
      const arr = parseJsonArray(content)
      if (
        Array.isArray(arr)
        && arr.length === items.length
        && arr.every(s => typeof s === 'string' && s.trim())
      ) {
        return (arr as string[]).map(s => s.replace(/\s*\n\s*/g, '').trim())
      }
      if (strict)
        throw new Error('返回形状不符')
      logWarn(`批翻译返回形状不符（${Array.isArray(arr)
        ? `长度 ${arr.length}`
        : typeof arr}），整页保原文`)
      return null
    }
    catch (err) {
      if (signal.aborted)
        throw err
      if (isRateLimited(err) && attempt < RATE_LIMIT_MAX_ATTEMPTS) {
        attempt++
        const delay = retryDelayMs(attempt)
        logWarn(`批翻译限流（429），${Math.round(delay / 1000)}s 后重试（${attempt}/${RATE_LIMIT_MAX_ATTEMPTS}）`)
        await sleepMs(delay, signal)
        continue
      }
      if (strict)
        throw err
      logWarn(`批翻译失败：${String(err instanceof Error
        ? err.message
        : err)}`)
      return null
    }
  }
}

/**
 * @description 术语词表翻译 prompt：候选列表小请求（本地挖掘后一次成表）。
 */
const TERM_LIST_PROMPT = `Translate the following technical terms into 简体中文.

### Rules
1. Translate each term into 简体中文.
2. Keep proper names, model names, and dataset names in English unless a well-known translation exists.
3. Ensure consistent translations across terms.

### Output Format
- Return ONLY a valid JSON array.
- Each element: {"src": "...", "tgt": "..."}, one object per input term, same order.
- No comments, no backticks, no extra text.`

/**
 * @description 术语词表翻译：候选（≤60/批）逐批请求 {"src","tgt"}。仅 429 限流走指数退避自动重试。
 *   （上限 5 次）；其余失败批跳过（不中断后续批）。
 * @returns 原始 [src, tgt] 对（可能含重复，由 finalizeTerms 投票归一）。
 */
export async function translateTermList(
  cfg: TranslateLlmConfig,
  candidates: string[],
  signal: AbortSignal,
): Promise<Array<[string, string]>> {
  const raw: Array<[string, string]> = []
  for (let i = 0; i < candidates.length; i += 60) {
    const batch = candidates.slice(i, i + 60)
    for (let attempt = 0; ;) {
      try {
        const content = await llmCall(cfg, TERM_LIST_PROMPT, JSON.stringify(batch), signal)
        const arr = parseJsonArray(content)
        if (!Array.isArray(arr))
          throw new TypeError('返回不是 JSON 数组')
        for (const item of arr) {
          if (!item || typeof item !== 'object')
            continue
          const rec = item as Record<string, unknown>
          const src = String(rec.src ?? '').trim()
          const tgt = String(rec.tgt ?? '').trim()
          if (!src || !tgt)
            continue
          if (src === tgt && src.length < 3)
            continue
          if (src.length >= 100)
            continue
          raw.push([src, tgt])
        }
        break
      }
      catch (err) {
        if (signal.aborted)
          throw err
        if (isRateLimited(err) && attempt < RATE_LIMIT_MAX_ATTEMPTS) {
          attempt++
          const delay = retryDelayMs(attempt)
          logWarn(`术语批限流（429），${Math.round(delay / 1000)}s 后重试（${attempt}/${RATE_LIMIT_MAX_ATTEMPTS}）`)
          await sleepMs(delay, signal)
          continue
        }
        logWarn(`术语批翻译失败，跳过该批：${String(err instanceof Error
          ? err.message
          : err)}`)
        break
      }
    }
  }
  return raw
}

/** 主进程日志的惰性引用（避免 pipeline 模块直接依赖 electron-log 的循环顾虑） */
let warn: ((msg: string) => void) | null = null

/**
 * @description 编排层注入日志出口（service 装配时调用一次）。
 */
export function setLlmLogger(fn: (msg: string) => void): void {
  warn = fn
}

/**
 * @description 经注入的 logger 记警告（未接线时静默）。
 */
function logWarn(msg: string): void {
  warn?.(msg)
}

/**
 * @description 占位符还原：容错匹配 {vN}（容忍空格/大小写），剥除幻觉占位符。
 *   缺失占位符的公式原文追加段尾（信息不丢）。
 */
export function restorePlaceholders(text: string, spans: TranslateSpan[]): string {
  const allowed = new Set(spans.map(s => `v${s.id}`))
  const stripped = text.replace(/\{\s*(v\s*\d+)\s*\}/gi, (m, inner: string) => {
    const key = inner.replace(/\s+/g, '').toLowerCase()
    return allowed.has(key)
      ? `{${key}}`
      : ''
  })
  const missing: string[] = []
  let result = stripped
  for (const s of spans) {
    const re = new RegExp(`\\{\\s*v\\s*${s.id}\\s*\\}`, 'g')
    if (re.test(result)) {
      result = result.replace(re, () => s.chars)
    }
    else {
      missing.push(s.chars)
    }
  }
  if (missing.length)
    result = `${result} ${missing.join(' ')}`.trim()
  return result
}
