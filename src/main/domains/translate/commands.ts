/**
 * @description translate 域命令：触发/取消翻译、连接测试（LLM 档案 + 商业引擎凭证）、划词翻译、缓存与术语表统计清理。
 */

import { type Cmd } from '@main/app/backend'
import { getSettings } from '@main/domains/settings'
import { commercialEngineTest } from '@main/domains/translate/pipeline/engines'
import { llmCall, type TranslateLlmConfig } from '@main/domains/translate/pipeline/llm'
import { cacheClear, cacheCount, glossaryClear, glossaryPaperCount } from '@main/domains/translate/repos'
import { translate } from '@main/domains/translate/service'
import {
  commercialCfgsOf,
  isCommercialTranslateEngine,
} from '@shared/lib/translateEngines'
import { TITLE_BATCH_ACTIONS } from '@shared/types'
import log from 'electron-log/main'

const trLog = log.scope('translate')

/**
 * @description 归一测试连接入参为 API 配置（模型管理页传当前编辑值）。
 */
function readCfg(a: Record<string, unknown>): TranslateLlmConfig {
  return {
    baseUrl: String(a.baseUrl ?? '').replace(/\/+$/, ''),
    key: String(a.key ?? ''),
    model: String(a.model ?? ''),
  }
}

export const commands: Record<string, Cmd> = {
  /**
   * @description 触发 PDF 附件翻译；pageRange 可限定选中的页码范围。
   */
  translate_attachment: (d, a) => {
    const pageRange = a.pageRange
    if (pageRange !== undefined && typeof pageRange !== 'string') {
      throw new Error('页码范围格式无效')
    }
    const runId = d.trans.start(String(a.attachmentId), pageRange)
    return { ok: true, runId }
  },

  /**
   * @description 取消指定翻译并等待任务收尾。
   */
  cancel_translation: async (d, a) => {
    const { runId } = a
    if (typeof runId !== 'string' || !runId)
      throw new Error('翻译任务 id 无效')
    return { ok: await d.trans.cancelRun(String(a.attachmentId), runId) }
  },

  /* 连接测试：一次最小 chat 请求（真实 token 消耗个位数）；失败带人话错误 */
  translate_test: async (d, a) => {
    const started = Date.now()
    const cfg = readCfg(a)
    if (!cfg.baseUrl || !cfg.model)
      return { ok: false, error: '请填写 API 地址与模型' }
    try {
      const out = await llmCall(
        cfg,
        'You are a translator. Reply with the translation only.',
        'Translate to Chinese: hello',
        AbortSignal.timeout(30_000),
      )
      return {
        ok: Boolean(out.trim()),
        elapsedMs: Date.now() - started,
      }
    }
    catch (err) {
      return {
        ok: false,
        error: err instanceof Error
          ? err.message
          : String(err),
      }
    }
  },

  /* 商业引擎连接测试：以凭证卡当前编辑值发一次最小试译（消耗极少量额度）；失败带人话错误 */
  translate_engine_test: async (d, a) => {
    const engine = a.engine
    if (!isCommercialTranslateEngine(engine))
      return { ok: false, error: '未知引擎' }
    const cfgs = commercialCfgsOf({ [engine]: a.config })
    if (!cfgs[engine])
      return { ok: false, error: '凭证未填完整（可选字段除外）' }
    const started = Date.now()
    try {
      const out = await commercialEngineTest(engine, cfgs, AbortSignal.timeout(30_000))
      return {
        ok: Boolean(out.trim()),
        elapsedMs: Date.now() - started,
      }
    }
    catch (err) {
      return {
        ok: false,
        error: err instanceof Error
          ? err.message
          : String(err),
      }
    }
  },

  /** 单篇标题翻译与手动编辑。 */
  translate_paper_title: (d, { paperId, title, previous, value }) => {
    if (typeof paperId !== 'string' || !paperId || typeof title !== 'string' || !title.trim()
      || typeof previous !== 'string' || (value !== undefined && typeof value !== 'string')) {
      throw new Error('标题翻译参数无效')
    }
    return d.trans.titles.single({ id: paperId, title, previous }, value)
  },

  /** 按当前列表范围翻译标题。 */
  title_batch: (d, a) => {
    const action = TITLE_BATCH_ACTIONS.find(item => item === a.action)
    if (!action)
      throw new Error('标题翻译操作无效')
    return d.trans.titles.control(action, a.filter)
  },

  /* 划词：按语言单位路由翻译（缓存优先） */
  translate_selection: async (d, a) => {
    const raw = String(a.text ?? '').trim()
    if (!raw)
      return { ok: false, error: '选区为空' }
    const s = getSettings(d.core) as Record<string, unknown>
    return translate(d.core.localHandle, raw, s, AbortSignal.timeout(30_000))
  },

  /* 清理区统计（缓存条数 / 有术语表的论文数） */
  translate_stats: d => ({
    cacheCount: cacheCount(d.core.localHandle),
    glossaryPapers: glossaryPaperCount(d.core.localHandle),
  }),

  /* 清空块级翻译缓存（术语表不动） */
  translate_clear_cache: (d) => {
    cacheClear(d.core.localHandle)
    return { ok: true }
  },

  /* 清空全部术语表（重翻会重新挖掘） */
  translate_clear_glossary: (d) => {
    const count = glossaryClear(d.core.localHandle)
    trLog.info(`全部术语表清空完成: scope=all count=${count}`)
    return { ok: true }
  },
}
