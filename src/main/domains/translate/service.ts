/**
 * @description translate 域编排：论文行右键触发 → 检测（提取引擎 translateDetect，秒级 CPU）→
 * 跳过规则/并段 → 术语（DB 复用或挖掘）→ 翻译（缓存优先；页间并发跑，全局并发闸跨论文限流，
 * 标题链为静态原文快照故各页零顺序依赖）→ 占位还原 → 等线即时子集回填 → 译文 PDF 挂附件。
 */

import { rmSync } from 'node:fs'
import { setImmediate } from 'node:timers/promises'
import { assertAttachmentTarget, type AttachmentTarget, captureAttachmentTarget, commitAttachmentDraft, getAttachment } from '@main/domains/attachments'
import { encodeTranslatePageRanges, type ExtractorService, hasLatestPartialTranslateDetect, insertTask, requireModels } from '@main/domains/extract'
import { backfillPdf } from '@main/domains/translate/backfill'
import { datamuseLookup, detectSingleWord, dictionaryLookup, INDEX_CFG, resolveTranslateChoice, translateByEngine, type TranslateEngine, youdaoLookup } from '@main/domains/translate/pipeline/engines'
import { restorePlaceholders, setLlmLogger, TRANSLATE_PROMPT_VER, type TranslateLlmConfig, type TranslateLlmItem } from '@main/domains/translate/pipeline/llm'
import { applySkipRules, mergeSlivers } from '@main/domains/translate/pipeline/skipMerge'
import { buildGlossary, glossaryBlockFor } from '@main/domains/translate/pipeline/terms'
import { cacheGet, cacheGetMany, cachePurgeExpired, cacheSet, glossaryDeleteByPaper, glossaryList, glossaryReplace } from '@main/domains/translate/repos'
import { DynamicSemaphore } from '@main/domains/translate/semaphore'
import { type Core, type Emitter } from '@main/infra/core'
import { type DbHandle } from '@main/infra/db/client'
import { isStorageFrozen } from '@main/infra/freeze'
import { attachmentPath } from '@main/infra/paths'
import { LAYOUT_CLS } from '@shared/lib/layoutModel'
import { clampRange, TRANSLATE_CACHE_TTL_DEF, TRANSLATE_CONCURRENCY } from '@shared/lib/settingsMeta'
import { isCommercialTranslateEngine, isWordEngineExtra, type TranslateCommercialCfgs } from '@shared/lib/translateEngines'
import {
  type TranslateBlockData,
  type TranslateDetectResult,
  type TranslatePageData,
  type TranslatePageRange,
  type TranslateProgress,
  type TranslateRun,
  type TranslateStage,
} from '@shared/types'
import log from 'electron-log/main'

const trLog = log.scope('translate')

export interface TranslateDeps {
  core: Core
  emit: Emitter
  getSettings: () => Record<string, unknown>
}

/**
 * @description 单次 PDF 翻译的运行状态。
 */
interface RunningJob extends TranslateRun {
  zhName: string
  source: AttachmentTarget
  target: AttachmentTarget
  engine: TranslateEngine
  commercial: TranslateCommercialCfgs
  abort: AbortController
  completion: Promise<void>
}

/**
 * @description 翻译编排的终态事件及补充信息。
 */
type TranslateOutcome
  = | { event: 'translate-done', failedPages: number }
    | { event: 'translate-cancelled' }
    | { event: 'translate-failed', error: string }

/**
 * @description 编排级 LLM 单请求超时（毫秒）。
 */
const LLM_CALL_TIMEOUT_MS = 180_000

/**
 * @description 解析用户输入的页码范围；空白输入表示整册。
 * @param value 英文逗号分隔的单页或闭区间，如 1-3,5；空白表示整册。
 * @returns 归一化后的升序、无重叠页码范围；整册返回 undefined。
 * @remarks 页码从 1 起算且仅接受半角阿拉伯数字组成的正整数；区间包含首尾且起始页不得大于结束页。
 *   空格可出现在逗号和连字符两侧，PDF 页数上限在检测阶段校验。
 */
function parsePageRanges(value?: string): TranslatePageRange[] | undefined {
  if (value === undefined || !value.trim())
    return undefined
  const ranges = value.split(',').map((part): TranslatePageRange => {
    const match = part.trim().match(/^(\d+)(?:\s*-\s*(\d+))?$/)
    if (!match)
      throw new Error('页码范围格式无效，请输入如 1-3,5')
    const from = Number(match[1])
    const to = Number(match[2] ?? match[1])
    if (!Number.isSafeInteger(from) || !Number.isSafeInteger(to) || from < 1 || to < 1) {
      throw new Error('页码必须是大于 0 的整数')
    }
    if (to < from)
      throw new Error('页码范围结束页不能小于起始页')
    return { from, to }
  })
  ranges.sort((a, b) => a.from - b.from || a.to - b.to)
  const normalized: TranslatePageRange[] = []
  for (const range of ranges) {
    const last = normalized.at(-1)
    if (last && range.from <= last.to + 1)
      last.to = Math.max(last.to, range.to)
    else normalized.push({ ...range })
  }
  return normalized
}

/**
 * @description 翻译缓存键参数快照（prompt 语义变更需 bump TRANSLATE_PROMPT_VER；端点身份进键，
 *  避免不同档案的同名模型共用缓存；不含术语表因子——术语表本身持久化复用，非确定性抽取若进键会让缓存全 miss 违背断点续翻初衷）。
 */
function cacheParams(cfg: TranslateLlmConfig): string {
  return JSON.stringify({ model: cfg.model, baseUrl: cfg.baseUrl, pv: TRANSLATE_PROMPT_VER })
}

/**
 * @description 缓存过期判定截止毫秒时间戳（写入时间早于它的条目视为过期）。
 * @param ttlMin 有效期分钟数（0=永久；非法值回落默认档）。
 * @returns 截止毫秒时间戳；null=不判过期。
 */
function cacheCutoff(ttlMin: number): number | null {
  const n = Number.isFinite(ttlMin)
    ? Math.round(ttlMin)
    : TRANSLATE_CACHE_TTL_DEF
  return n > 0
    ? Date.now() - n * 60_000
    : null
}

/**
 * @description 单文本引擎翻译（缓存优先）：先查全局翻译缓存，未命中按引擎翻译并回写缓存；目标语言固定中文。
 * @param handle 数据库句柄。
 * @param engine 解析后的内部引擎（调用方经 resolveTranslateChoice 得到）。
 * @param text 待翻译文本。
 * @param cfg LLM 配置（仅 openai-compat 使用；解析已保证字段完整）。
 * @param commercial 商业引擎凭证表（仅商业引擎消费；解析整表透传）。
 * @param signal 中止信号。
 * @param cutoffMs 过期判定截止毫秒时间戳；null=不判过期。
 * @returns 成功 { text }，失败 { error }。
 */
export async function translateText(
  handle: DbHandle,
  engine: TranslateEngine,
  text: string,
  cfg: TranslateLlmConfig,
  commercial: TranslateCommercialCfgs,
  signal: AbortSignal,
  cutoffMs: number | null,
): Promise<{ text?: string, error?: string }> {
  const src = text.trim()
  if (!src)
    return { error: '内容为空' }
  const ckey = {
    engine,
    params: engine === 'openai-compat'
      ? cacheParams(cfg)
      : JSON.stringify({ tl: 'zh-CN' }),
  }
  const hit = cacheGet(handle, ckey, src, cutoffMs)
  if (hit)
    return { text: hit }
  try {
    const out = await translateByEngine(engine, cfg, [
      { text: src, ctx: '' },
    ], '', commercial, signal, true)
    const t = out?.[0]
    if (!t)
      return { error: '翻译失败' }
    cacheSet(handle, ckey, src, t)
    return { text: t }
  }
  catch (err) {
    return {
      error: err instanceof Error
        ? err.message
        : String(err),
    }
  }
}

/**
 * @description 非 PDF 翻译点的统一入口：按文本语言单位路由引擎——单个英文单词走单词翻译引擎
 *   （词典类附加引擎仅单词可选，先行分流），其余走句子翻译引擎。
 * @param cacheHandle 翻译缓存库句柄（local.sqlite；查询与引擎翻译均缓存优先）。
 * @param text 待翻译文本（内部去首尾空白）。
 * @param settings 全量设置（读 wordTranslateEngine / sentenceTranslateEngine / translateProfiles / translateCacheTtl）。
 * @param signal 中止信号。
 * @returns 成功时返回译文；失败时返回可读的错误信息。
 * @remarks 路由只看文本语言单位，与调用方场景无关；新增翻译点一律走本函数。
 */
export async function translate(
  cacheHandle: DbHandle,
  text: string,
  settings: Record<string, unknown>,
  signal: AbortSignal,
): Promise<{ ok: true, text: string } | { ok: false, error: string }> {
  const src = text.trim()
  if (!src)
    return { ok: false, error: '内容为空' }
  const cutoff = cacheCutoff(Number(settings.translateCacheTtl))
  if (cutoff !== null)
    cachePurgeExpired(cacheHandle, cutoff)
  const word = detectSingleWord(src)
  const choice = word ? settings.wordTranslateEngine : settings.sentenceTranslateEngine
  try {
    // 词典类单词引擎在解析器值域之外，先行分流（查询成功落缓存，失败不缓存）
    if (word && isWordEngineExtra(choice)) {
      const ckey = {
        engine: choice,
        params: JSON.stringify({ tl: 'zh-CN' }),
      }
      const hit = cacheGet(cacheHandle, ckey, word, cutoff)
      if (hit)
        return { ok: true, text: hit }
      const out
        = choice === 'dictionary'
          ? await dictionaryLookup(word, signal)
          : choice === 'datamuse'
            ? await datamuseLookup(word, signal)
            : await youdaoLookup(word, signal)
      if (out) {
        cacheSet(cacheHandle, ckey, word, out)
        return { ok: true, text: out }
      }
      return {
        ok: false,
        error: choice === 'datamuse'
          ? '未找到相关词'
          : '未找到该词释义',
      }
    }
    const resolved = resolveTranslateChoice(choice, settings.translateProfiles, settings.translateCommercial)
    if (!resolved) {
      return {
        ok: false,
        error: isCommercialTranslateEngine(choice)
          ? '该引擎凭证未配置完整，请在设置「翻译」页填写'
          : '未找到所选模型，请在设置「模型」页添加并重新选择',
      }
    }
    const r = await translateText(
      cacheHandle,
      resolved.engine,
      src,
      resolved.cfg,
      resolved.commercial,
      signal,
      cutoff,
    )
    return r.text !== undefined
      ? { ok: true, text: r.text }
      : { ok: false, error: r.error ?? '翻译失败' }
  }
  catch (err) {
    return {
      ok: false,
      error: err instanceof Error
        ? err.message
        : String(err),
    }
  }
}

/**
 * @description 检测/编排取消信号与单请求超时的组合信号。
 */
function combined(signal: AbortSignal): AbortSignal {
  return AbortSignal.any([
    signal,
    AbortSignal.timeout(LLM_CALL_TIMEOUT_MS),
  ])
}

/**
 * @description 块上下文（对齐 BabelDOC context_block）：全文首标题 + 最近标题 + 公式占位提示。
 */
function ctxFor(b: TranslateBlockData, docTitle: string | null, recentTitle: string | null): string {
  const lines: string[] = []
  if (docTitle)
    lines.push(`1. First title in the full text: ${docTitle}`)
  if (recentTitle && recentTitle !== docTitle)
    lines.push(`2. The most recent title is: ${recentTitle}`)
  if (b.spans.length) {
    lines.push(
      `3. Formula placeholder hint: ${b.spans.map(s => `{v${s.id}}`).join(' ')} are formula placeholders. Keep them exactly as-is.`,
    )
  }
  return lines.join('\n')
}

export class TranslateService {
  private deps: TranslateDeps
  private extractor: ExtractorService | null = null
  private running = new Map<string, RunningJob>()
  private detectWaiters = new Map<string, (v: TranslateDetectResult) => void>()
  /** LLM 并发闸：单实例跨论文任务共享额度（容量随设置在 start 时调整） */
  private llmSlots = new DynamicSemaphore(TRANSLATE_CONCURRENCY.def)

  /**
   * @description 组装翻译编排服务。
   * @param deps 依赖包（事件广播与设置读取）。
   * @remarks 构造即接线 LLM 内部警告日志出口（不接线则批失败完全静默）；构造即清扫过期缓存条目（TTL>0 时）。
   */
  constructor(deps: TranslateDeps) {
    this.deps = deps
    // LLM/管线内部失败经此出口落日志（不接线则批失败完全静默，排障无据）
    setLlmLogger(msg => trLog.warn(msg))
  }

  /**
   * @description 装配期回填提取引擎引用（构造时引擎尚未创建；编排期才使用）。
   */
  attachExtractor(extractor: ExtractorService): void {
    this.extractor = extractor
  }

  /**
   * @description 检测任务回值桥（extract 引擎 runner.settled 回调进入）。
   */
  resolveDetect(rowId: string, result: TranslateDetectResult): void {
    const resolve = this.detectWaiters.get(rowId)
    if (!resolve)
      return
    this.detectWaiters.delete(rowId)
    resolve(result)
  }

  /**
   * @description 按附件启动 PDF 翻译，可选限制为指定页码范围。
   * @param attachmentId PDF 附件 id。
   * @param pageRange 英文逗号分隔的单页或闭区间，如 1-3,5；空白表示整册。
   * @returns 本次翻译的任务 id。
   * @remarks 页码从 1 起算且仅接受半角阿拉伯数字组成的正整数；区间含首尾，起始页不得大于结束页。
   *   空格可出现在分隔符两侧；范围会自动排序并合并重复、重叠或相邻项，PDF 页数上限由检测 worker 校验。
   */
  start(attachmentId: string, pageRange?: string): string {
    if (isStorageFrozen())
      throw new Error('存储位置迁移中，暂时无法开始翻译')
    const extractor = this.extractor
    if (!extractor)
      throw new Error('提取引擎未就绪')
    if (this.running.has(attachmentId))
      throw new Error('该附件正在翻译中')
    const selectedRanges = parsePageRanges(pageRange)
    const { core, getSettings } = this.deps
    const s = getSettings()
    const resolved = resolveTranslateChoice(s.pdfTranslateEngine, s.translateProfiles, s.translateCommercial)
    if (!resolved) {
      throw isCommercialTranslateEngine(s.pdfTranslateEngine)
        ? new Error('所选引擎凭证未配置完整，请在设置「翻译」页填写')
        : new Error('未找到所选模型，请在设置「模型」页添加并重新选择')
    }
    const { engine, cfg, commercial } = resolved
    this.llmSlots.tune(clampRange(s.translateConcurrency, TRANSLATE_CONCURRENCY))
    requireModels(core, 'layout')
    const cacheCutoffMs = cacheCutoff(Number(s.translateCacheTtl))
    if (cacheCutoffMs !== null)
      cachePurgeExpired(this.deps.core.localHandle, cacheCutoffMs)
    const att = getAttachment(core.handle, attachmentId)
    if (!att)
      throw new Error('附件不存在')
    if (String(att.ext).toLowerCase() !== 'pdf')
      throw new Error('仅支持 PDF 附件翻译')
    const paperId = String(att.item_id)
    const fileName = String(att.file_name)
    const zhName = `${fileName.replace(/\.pdf$/i, '')}.zh.pdf`
    const pdfPath = attachmentPath(core, paperId, fileName)
    const source = captureAttachmentTarget(core, paperId, fileName)
    const target = captureAttachmentTarget(core, paperId, zhName)
    if (source.attachmentId !== attachmentId || !source.version)
      throw new Error('源 PDF 附件已变化')
    const refreshGlossary
      = selectedRanges !== undefined || hasLatestPartialTranslateDetect(core.localHandle, attachmentId)
    const rowId = insertTask(core.localHandle, {
      kind: 'translateDetect',
      paperId,
      attachmentId,
      pdfPath,
      priority: 50,
      outputs: selectedRanges
        ? [
            encodeTranslatePageRanges(selectedRanges),
          ]
        : undefined,
    })
    if (!rowId)
      throw new Error('该附件已有翻译任务进行中')
    const job: RunningJob = {
      runId: rowId,
      paperId,
      attachmentId,
      fileName,
      zhName,
      source,
      target,
      engine,
      commercial,
      abort: new AbortController(),
      completion: Promise.resolve()
        .then(() => this.orchestrate(job, extractor, cfg, pdfPath, refreshGlossary, cacheCutoffMs))
        .catch((error: unknown) => {
          trLog.error(`翻译终态广播失败 ${rowId}：`, error)
        }),
    }
    this.running.set(attachmentId, job)
    return job.runId
  }

  /**
   * @description 删除附件或论文前同步中止关联翻译的写入路径。
   */
  cancel(attachmentId: string): void {
    const job = this.running.get(attachmentId)
    if (job)
      this.abortJob(job)
  }

  /**
   * @description 取消指定翻译，并等待其释放任务占用。
   * @returns 任务 id 与当前运行匹配时返回 true。
   */
  async cancelRun(attachmentId: string, runId: string): Promise<boolean> {
    const job = this.running.get(attachmentId)
    if (job?.runId !== runId)
      return false
    this.abortJob(job)
    await job.completion
    return true
  }

  /**
   * @description 先撤销持久化检测任务，再中止编排和检测等待。
   */
  private abortJob(job: RunningJob): void {
    if (job.abort.signal.aborted)
      return
    this.extractor?.cancelTask(job.runId)
    job.abort.abort()
    this.resolveDetect(job.runId, { pages: null, cancelled: true })
  }

  /**
   * @description 取消全部进行中的翻译并等待退出写入路径，已落库的缓存和术语可供续翻。
   */
  async cancelAll(): Promise<void> {
    const results = await Promise.allSettled(Array.from(
      this.running.values(),
      job => this.cancelRun(job.attachmentId, job.runId),
    ))
    const failed = results.find(result => result.status === 'rejected')
    if (failed)
      throw failed.reason
  }

  /**
   * @description 论文删除后的本机表清理：清其术语表行（跨库无 FK 级联，删论文命令编排层调用）。
   */
  purgeGlossary(paperId: string): void {
    glossaryDeleteByPaper(this.deps.core.localHandle, paperId)
  }

  /**
   * @description 编排主流程（后台异步）：检测 → 规则 → 术语 → 翻译 → 回填落附件。
   * @param job 运行中的翻译任务。
   * @param extractor 版面检测任务的提取引擎。
   * @param cfg 翻译端点配置（仅 LLM 类引擎消费）。
   * @param pdfPath 源 PDF 路径。
   * @param refreshGlossary 当前范围或最近一次部分翻译要求补充术语。
   * @param cacheCutoffMs 缓存过期截止时间；null 表示不判过期。
   */
  private async orchestrate(
    job: RunningJob,
    extractor: ExtractorService,
    cfg: TranslateLlmConfig,
    pdfPath: string,
    refreshGlossary: boolean,
    cacheCutoffMs: number | null,
  ): Promise<void> {
    const { core, emit } = this.deps
    const { runId, paperId, attachmentId, fileName } = job
    const signal = job.abort.signal
    let outcome: TranslateOutcome
    try {
      signal.throwIfAborted()
      const wait = new Promise<TranslateDetectResult>((resolve) => {
        this.detectWaiters.set(job.runId, resolve)
      })
      emit('translate-started', {
        runId,
        paperId,
        attachmentId,
        fileName,
      } satisfies TranslateRun)
      extractor.notify()
      const detected = await wait
      if (detected.cancelled)
        job.abort.abort()
      signal.throwIfAborted()
      if (!detected.pages || !detected.pages.length) {
        throw new Error(detected.error || '版面检测失败')
      }
      const pages: TranslatePageData[] = detected.pages

      // 2. 跳过规则 + 碎块并段（逐页），按阅读序铺平可翻译块
      const translatable: TranslateBlockData[] = []
      for (const [pi, pg] of pages.entries()) {
        if (pi % 8 === 0)
          await setImmediate(undefined, { signal })
        applySkipRules(pg.blocks, pi)
        mergeSlivers(pg.blocks)
        for (const b of pg.blocks.sort((a, b) => a.y1 - b.y1 || a.x1 - b.x1)) {
          if (!b.skip && !b.merged)
            translatable.push(b)
        }
      }

      // 3. 术语表：LLM 批翻译类引擎（openai-compat / index-translate）挖/复用；
      //    谷歌/必应与商业引擎无术语机制，保持空表
      this.emitProgress(job, 'terms', 0, 0)
      let glossary: Array<{ src: string, tgt: string }> = []
      if (job.engine === 'openai-compat' || job.engine === 'index-translate') {
        glossary = glossaryList(core.localHandle, job.paperId)
        if (!glossary.length || refreshGlossary) {
          const pureNoise = (t: string) => /^[\s0-9{v}[\]().,-]+$/.test(t)
          await this.llmSlots.acquire(signal)
          let mined: Array<{ src: string, tgt: string }>
          try {
            signal.throwIfAborted()
            mined = await buildGlossary(
              job.engine === 'index-translate'
                ? INDEX_CFG
                : cfg,
              translatable.filter(b => !pureNoise(b.text)).map(b => b.text),
              signal,
            )
          }
          finally {
            this.llmSlots.release()
          }
          signal.throwIfAborted()
          const merged = new Map<string, { src: string, tgt: string }>()
          for (const entry of glossary) {
            const key = entry.src.toLowerCase().replace(/\s+/g, ' ').trim()
            if (key && !merged.has(key))
              merged.set(key, entry)
          }
          for (const entry of mined) {
            const key = entry.src.toLowerCase().replace(/\s+/g, ' ').trim()
            if (key && !merged.has(key))
              merged.set(key, entry)
          }
          glossary = [
            ...merged.values(),
          ]
          glossaryReplace(core.localHandle, job.paperId, glossary)
          trLog.info(`glossary updated ${job.paperId}: ${glossary.length} 条`)
        }
      }

      // 4. 页间并发翻译（缓存优先；批失败整页保原文不中断）
      const ckey = {
        engine: job.engine,
        params: job.engine === 'openai-compat'
          ? cacheParams(cfg)
          : JSON.stringify({ tl: 'zh-CN' }),
      }
      const total = translatable.length
      this.emitProgress(job, 'translate', 0, total)
      let done = 0
      let lastProgress = performance.now()
      const report = () => {
        const now = performance.now()
        if (done !== total && now - lastProgress < 100)
          return
        this.emitProgress(job, 'translate', done, total)
        lastProgress = now
      }
      // 按阅读序推进原文标题链，包括缓存命中的标题。仅为未命中块构造上下文。
      const docTitle = translatable.find(b => b.cls === LAYOUT_CLS.docTitle)?.text ?? null
      let recentTitle: string | null = null
      const ctxByBlock = new Map<TranslateBlockData, string>()
      const batchSize = 128
      for (let offset = 0; offset < total; offset += batchSize) {
        await setImmediate(undefined, { signal })
        const batch = translatable.slice(offset, offset + batchSize)
        const sources = Array.from(new Set(batch.map(b => b.text)))
        const hits = cacheGetMany(core.localHandle, ckey, sources, cacheCutoffMs)
        const before = done
        for (const b of batch) {
          const hit = hits.get(b.text)
          if (hit) {
            b.zh = restorePlaceholders(hit, b.spans)
            done++
          }
          else {
            ctxByBlock.set(b, ctxFor(b, docTitle, recentTitle))
          }
          if (b.cls === LAYOUT_CLS.docTitle || b.cls === LAYOUT_CLS.paragraphTitle)
            recentTitle = b.text
        }
        if (done > before)
          report()
      }
      let failedPages = 0
      const runPage = async (pi: number): Promise<void> => {
        const misses: Array<{ b: TranslateBlockData, ctx: string }> = []
        for (const b of pages[pi].blocks) {
          const ctx = ctxByBlock.get(b)
          if (ctx !== undefined)
            misses.push({ b, ctx })
        }
        if (!misses.length)
          return
        const glossaryMd = glossaryBlockFor(
          misses.map(({ b }) => b.text).join('\n'),
          glossary,
        )
        const items: TranslateLlmItem[] = misses.map(({ b, ctx }) => ({ text: b.text, ctx }))
        await this.llmSlots.acquire(signal)
        let out: string[] | null
        try {
          signal.throwIfAborted()
          out = await translateByEngine(job.engine, cfg, items, glossaryMd, job.commercial, combined(signal))
        }
        catch (error) {
          // 仅用户取消中断整篇；单页超时/接口错误按页失败降级（整页保原文）
          if (signal.aborted)
            throw error
          trLog.error(
            `page ${pi + 1} 翻译失败（整页保原文）: ${error instanceof Error
              ? error.message
              : String(error)}`,
          )
          out = null
        }
        finally {
          this.llmSlots.release()
        }
        signal.throwIfAborted()
        if (!out) {
          failedPages++
          trLog.error(`page ${pi + 1} 翻译失败（整页保原文）`)
        }
        else {
          misses.forEach(({ b }, i) => {
            const t = out[i]
            if (typeof t === 'string' && t) {
              b.zh = restorePlaceholders(t, b.spans)
              cacheSet(core.localHandle, ckey, b.text, t)
            }
          })
        }
        done += misses.length
        report()
      }
      // 页任务按需领取，避免一次性创建整册的请求和取消监听。
      let nextPage = 0
      const runPages = async () => {
        let processed = 0
        while (nextPage < pages.length) {
          signal.throwIfAborted()
          await runPage(nextPage++)
          if (++processed % 8 === 0)
            await setImmediate(undefined, { signal })
        }
      }
      const count = Math.min(TRANSLATE_CONCURRENCY.max, ctxByBlock.size, pages.length)
      const settledPages = await Promise.allSettled(Array.from({ length: count }, runPages))
      signal.throwIfAborted()
      const failedPage = settledPages.find(result => result.status === 'rejected')
      if (failedPage)
        throw failedPage.reason

      // 5. 回填（等线即时子集）+ 落附件（同名覆盖，行已存在则复用）
      this.emitProgress(job, 'fill', 0, 0)
      const draft = await backfillPdf(pdfPath, attachmentPath(core, paperId, job.zhName), pages, signal)
      try {
        signal.throwIfAborted()
        assertAttachmentTarget(core, job.source)
        commitAttachmentDraft(core, job.target, draft, job.target.attachmentId
          ? 'update'
          : 'create', { isMain: false })
      }
      finally {
        rmSync(draft, { force: true })
      }
      trLog.info(`translate done ${job.paperId} :: ${job.zhName}`)
      outcome = { event: 'translate-done', failedPages }
    }
    catch (error) {
      if (this.detectWaiters.has(job.runId)) {
        try {
          extractor.cancelTask(job.runId)
        }
        catch (cleanupError) {
          trLog.error(`版面检测清理失败 ${job.runId}：`, cleanupError)
        }
      }
      if (signal.aborted) {
        trLog.info(`translate cancelled ${job.paperId} :: ${job.attachmentId}`)
        outcome = { event: 'translate-cancelled' }
      }
      else {
        const message = error instanceof Error
          ? error.message
          : String(error)
        trLog.error(`translate FAILED ${job.paperId} :: ${message}`)
        outcome = { event: 'translate-failed', error: message }
      }
    }
    finally {
      this.detectWaiters.delete(job.runId)
      this.running.delete(job.attachmentId)
    }
    const { event, ...details } = outcome
    emit(event, {
      runId,
      paperId,
      attachmentId,
      fileName: job.zhName,
      ...details,
    } satisfies TranslateRun)
  }

  /**
   * @description 广播翻译进度事件（translate-progress：stage + current/total）。
   */
  private emitProgress(job: RunningJob, stage: TranslateStage, current: number, total: number): void {
    this.deps.emit('translate-progress', {
      runId: job.runId,
      paperId: job.paperId,
      attachmentId: job.attachmentId,
      fileName: job.fileName,
      stage,
      current,
      total,
    } satisfies TranslateProgress)
  }
}
