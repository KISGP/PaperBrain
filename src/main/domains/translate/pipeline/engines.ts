/**
 * @description 翻译引擎分发：OpenAI 兼容（LLM 精细管线，术语表/标题上下文生效）、Index-Translate
 * （B 站免费公网翻译模型端点，免鉴权免配置，复用 LLM 批管线，术语表/上下文/占位符全生效）、
 * 谷歌/必应（免费公开端点，无 Key）与 DeepL/Azure/Google Cloud/阿里云/腾讯云/火山/有道智云（商业 BYOK
 * 端点，凭证存 settings.translateCommercial）——两者均跳过术语表与标题上下文，公式占位哨兵
 * 由调用方还原。设置层场景值为内置引擎、商业引擎或模型档案 id，经 resolveTranslateChoice 归一。
 * 划词另含词典（dictionaryapi）、相关词（datamuse）、有道词典（jsonapi）三个单词级引擎。
 * 全部端点经应用统一出口 appFetch 发起（遵守应用级代理设置）。
 */

import type { TranslateLlmConfig, TranslateLlmItem } from '@main/domains/translate/pipeline/llm'
import type { CommercialTranslateEngine, TranslateCommercialCfgs } from '@shared/lib/translateEngines'
import { createHash, createHmac, randomUUID } from 'node:crypto'
import { translateBatch } from '@main/domains/translate/pipeline/llm'
import { appFetch } from '@main/infra/proxy'
import {
  commercialCfgsOf,

  isBuiltinTranslateEngine,
  isCommercialTranslateEngine,
  profilesOf,

} from '@shared/lib/translateEngines'

/**
 * @description 内部分发用翻译引擎值：openai-compat 即模型档案（LLM 批管线）；商业引擎值为 BYOK 端点。
 */
export type TranslateEngine
  = | 'openai-compat'
    | 'index-translate'
    | 'google'
    | 'bing'
    | CommercialTranslateEngine

/**
 * @description 免费端点目标语言：谷歌用 BCP-47 的 zh-CN，必应用 zh-Hans。
 */
const GOOGLE_TARGET = 'zh-CN'
const BING_TARGET = 'zh-Hans'

/**
 * @description 谷歌免费端点单请求字符上限（超过按空白切段后拼接）。
 */
const GOOGLE_MAX_CHARS = 1_500
/**
 * @description 必应免费端点单批项数上限。
 */
const BING_MAX_ITEMS = 25
/**
 * @description 必应免费端点单批字符上限。
 */
const BING_MAX_CHARS = 2_500
/**
 * @description 必应免鉴权翻译端点（Edge 非公开路由，body 为 JSON 字符串数组）。
 */
const BING_ENDPOINT = 'https://edge.microsoft.com/translate/translatetext'
/**
 * @description Index-Translate 免费公网引擎配置：端点与模型固定、免鉴权（key 传空串）；限流策略官方未公开。
 *   导出供编排层术语挖掘按引擎选用。
 */
export const INDEX_CFG: TranslateLlmConfig = {
  baseUrl: 'https://index-translate.bilibili.com/v1',
  key: '',
  model: 'Index-Translate-35B-A3B',
}
/**
 * @description dictionaryapi.dev 英文词条端点（无 Key，仅单词；未收录返回 404）。
 */
const DICTIONARY_ENDPOINT = 'https://api.dictionaryapi.dev/api/v2/entries/en/'
/**
 * @description datamuse 相关词端点（无 Key；rel_syn 同义词 / ml 近义相关）。
 */
const DATAMUSE_ENDPOINT = 'https://api.datamuse.com/words'
/**
 * @description 有道词典 jsonapi 端点（无 Key；ec 段为英汉释义、音标、词形）。
 */
const YOUDAO_ENDPOINT = 'https://dict.youdao.com/jsonapi'

/** 词典类与内置免费引擎共用的占位配置：这些引擎不消费 LLM 配置，字段恒空。 */
const UNSET_CFG: TranslateLlmConfig = { baseUrl: '', key: '', model: '' }

/**
 * @description 场景选择解析结果：engine 为内部分发值；cfg 仅 openai-compat（模型档案）时有意义；
 *   commercial 为商业引擎凭证表（整表透传，分发侧按 engine 取条目）。
 */
export interface ResolvedTranslateChoice {
  engine: TranslateEngine
  cfg: TranslateLlmConfig
  commercial: TranslateCommercialCfgs
}

/**
 * @description 把场景选择值解析为内部引擎与配置：内置值按引擎直发；商业引擎要求凭证齐备
 *   （commercialCfgsOf 已剔除不完整条目）；档案 id 以 openai-compat（LLM 批管线）分发、
 *   cfg 取档案字段。词典类单词引擎不在本函数值域内，由词语选区调用方先行分流。
 * @param choice 设置层的场景选择值（内置引擎值、商业引擎值、档案 id 或任意历史残留）。
 * @param profilesRaw settings.translateProfiles 原值（按不可信输入解析）。
 * @param commercialRaw settings.translateCommercial 原值（按不可信输入解析）。
 * @returns 解析结果；失配（凭证缺失的商业引擎、指向已删除档案或旧版残留值）返回 null，
 *   调用方向用户报错，不做静默回落。
 */
export function resolveTranslateChoice(
  choice: unknown,
  profilesRaw: unknown,
  commercialRaw: unknown,
): ResolvedTranslateChoice | null {
  if (isBuiltinTranslateEngine(choice))
    return { engine: choice, cfg: UNSET_CFG, commercial: {} }
  const commercial = commercialCfgsOf(commercialRaw)
  if (isCommercialTranslateEngine(choice)) {
    return commercial[choice]
      ? { engine: choice, cfg: UNSET_CFG, commercial }
      : null
  }
  const profile = profilesOf(profilesRaw).find(p => p.id === choice)
  if (!profile)
    return null
  return {
    engine: 'openai-compat',
    cfg: { baseUrl: profile.baseUrl, key: profile.key, model: profile.model },
    commercial,
  }
}

/**
 * @description 判定选区是否为可查词典的单个英文单词（去首尾标点后无空白、由拉丁字母/连字符/撇号构成）。
 * @returns 归一后的单词；不是单个单词返回 null。
 */
export function detectSingleWord(text: string): string | null {
  // eslint-disable-next-line regexp/no-super-linear-backtracking -- 大小写折叠下首尾同集交替,输入为单行标题(短文本)
  const m = text.trim().match(/^[^A-Z]*([A-Z][A-Z'’-]*)[^A-Z]*$/i)
  return m ? m[1] : null
}

/**
 * @description 按字符上限把长文本切段（尽量在空白处断开，找不到合适断点则硬切）。
 */
function splitByChars(text: string, max: number): string[] {
  if (text.length <= max)
    return [text]
  const parts: string[] = []
  let rest = text
  while (rest.length > max) {
    let cut = rest.lastIndexOf(' ', max)
    if (cut < max * 0.5)
      cut = max
    parts.push(rest.slice(0, cut))
    rest = rest.slice(cut)
  }
  if (rest)
    parts.push(rest)
  return parts
}

/**
 * @description 谷歌免费端点翻译单段文本（translate_a/single，取分片译文拼接）。
 */
async function googleOne(text: string, signal: AbortSignal): Promise<string> {
  const url
    = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=${
      encodeURIComponent(GOOGLE_TARGET)
    }&dt=t&q=${
      encodeURIComponent(text)}`
  const res = await appFetch(url, { method: 'GET', signal })
  if (!res.ok)
    throw new Error(`谷歌翻译 HTTP ${res.status}`)
  const data = (await res.json())
  // 返回形状：[[[译文, 原文, ...], ...], ...]
  const seg = Array.isArray(data) && Array.isArray(data[0])
    ? (data[0] as unknown[])
    : []
  const parts = seg.map(s => (Array.isArray(s)
    ? String(s[0] ?? '')
    : '')).filter(Boolean)
  const out = parts.join('')
  if (!out.trim())
    throw new Error('谷歌翻译返回空结果')
  return out
}

/**
 * @description 谷歌翻译：逐段请求，长文本按字符上限切段后拼接。
 * @returns 与输入等长的译文数组。
 */
export async function translateGoogle(texts: string[], signal: AbortSignal): Promise<string[]> {
  const out: string[] = []
  for (const raw of texts) {
    if (signal.aborted)
      throw signal.reason
    const parts: string[] = []
    for (const chunk of splitByChars(raw, GOOGLE_MAX_CHARS)) {
      parts.push(chunk.trim()
        ? await googleOne(chunk, signal)
        : chunk)
    }
    out.push(parts.join(''))
  }
  return out
}

/**
 * @description 必应单批请求（POST JSON 字符串数组，返回与输入等长的译文数组）。
 */
async function bingOne(batch: string[], signal: AbortSignal): Promise<string[]> {
  const body = JSON.stringify(batch)
  const url = `${BING_ENDPOINT}?from=&to=${encodeURIComponent(BING_TARGET)}&isEnterpriseClient=false`
  const res = await appFetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body,
    signal,
  })
  if (!res.ok)
    throw new Error(`必应翻译 HTTP ${res.status}`)
  const data = (await res.json()) as Array<{ translations?: Array<{ text?: unknown }> }>
  if (!Array.isArray(data) || data.length !== batch.length)
    throw new Error('必应翻译返回形状不符')
  return data.map(d => String(d?.translations?.[0]?.text ?? ''))
}

/**
 * @description 必应免鉴权端点批量翻译（按项数与字符上限分批；超上限的单条按空白切段逐段请求后拼回）。
 * @returns 与输入等长的译文数组。
 */
async function translateBing(texts: string[], signal: AbortSignal): Promise<string[]> {
  const result: string[] = Array.from({ length: texts.length }, () => '')
  let i = 0
  while (i < texts.length) {
    if (signal.aborted)
      throw signal.reason
    // 超上限单条独立处理：整条直发必被端点拒绝（整页保原文），切段拼回与谷歌路径对称
    if (texts[i].length > BING_MAX_CHARS) {
      const parts: string[] = []
      for (const chunk of splitByChars(texts[i], BING_MAX_CHARS)) {
        parts.push(chunk.trim()
          ? (await bingOne([chunk], signal))[0] ?? ''
          : chunk)
      }
      result[i] = parts.join('')
      i++
      continue
    }
    const idx: number[] = []
    let chars = 0
    while (
      i < texts.length
      && idx.length < BING_MAX_ITEMS
      && texts[i].length <= BING_MAX_CHARS
      && (idx.length === 0 || chars + texts[i].length <= BING_MAX_CHARS)
    ) {
      idx.push(i)
      chars += texts[i].length
      i++
    }
    const out = await bingOne(
      idx.map(k => texts[k]),
      signal,
    )
    out.forEach((t, n) => {
      result[idx[n]] = t
    })
  }
  return result
}

/**
 * @description dictionaryapi 词条解析形状。
 */
interface DictEntry {
  phonetic?: string
  phonetics?: Array<{ text?: string }>
  meanings?: Array<{
    partOfSpeech?: string
    definitions?: Array<{ definition?: string, example?: string }>
  }>
}

/**
 * @description 查 dictionaryapi 英文释义，格式化为「音标 + 逐词性逐条释义/例句」的多行文本（详尽）。
 * @remarks 仅接受单个英文单词；未收录返回空串，网络或状态异常抛错。
 */
export async function dictionaryLookup(word: string, signal: AbortSignal): Promise<string> {
  const res = await appFetch(DICTIONARY_ENDPOINT + encodeURIComponent(word), { method: 'GET', signal })
  if (res.status === 404)
    return ''
  if (!res.ok)
    throw new Error(`词典查询 HTTP ${res.status}`)
  const data = (await res.json())
  const entries = Array.isArray(data)
    ? (data as DictEntry[])
    : []
  const lines: string[] = []
  const phon = entries[0]?.phonetic ?? entries.flatMap(e => e.phonetics ?? []).find(p => p.text)?.text
  if (phon)
    lines.push(phon)
  entries.forEach((entry) => {
    (entry.meanings ?? []).forEach((m) => {
      lines.push(m.partOfSpeech
        ? `【${m.partOfSpeech}】`
        : '【释义】');
      (m.definitions ?? []).forEach((d, i) => {
        if (!d.definition)
          return
        lines.push(`${i + 1}. ${d.definition}${d.example
          ? `（例：${d.example}）`
          : ''}`)
      })
    })
  })
  return lines.join('\n').trim()
}

/**
 * @description 查 datamuse 同义词（rel_syn）与相关词（ml），合并去重后以顿号连接。
 * @remarks 仅接受英文单词/短语；无结果返回空串，网络或状态异常抛错。
 */
export async function datamuseLookup(word: string, signal: AbortSignal): Promise<string> {
  const q = encodeURIComponent(word)
  const urls = [`${DATAMUSE_ENDPOINT}?rel_syn=${q}&max=100`, `${DATAMUSE_ENDPOINT}?ml=${q}&max=100`]
  const seen = new Set<string>()
  const words: string[] = []
  const key0 = word.toLowerCase()
  for (const url of urls) {
    if (signal.aborted)
      throw signal.reason
    const res = await appFetch(url, { method: 'GET', signal })
    if (!res.ok)
      throw new Error(`相关词查询 HTTP ${res.status}`)
    const data = (await res.json()) as Array<{ word?: string }>
    if (!Array.isArray(data))
      continue
    for (const item of data) {
      const w = String(item?.word ?? '').trim()
      const key = w.toLowerCase()
      if (!w || key === key0 || seen.has(key))
        continue
      seen.add(key)
      words.push(w)
    }
  }
  return words.join('、')
}

/**
 * @description 有道 jsonapi 英汉词条形状（仅取 ec 段）。
 */
interface YoudaoEc {
  word?: Array<{
    usphone?: string
    ukphone?: string
    trs?: Array<{ tr?: Array<{ l?: { i?: unknown } }> }>
    wfs?: Array<{ wf?: { name?: string, value?: string } }>
  }>
}

/**
 * @description 有道查词请求头：带常规桌面 UA，避免默认网络栈被拒。
 */
const YOUDAO_HEADERS: Record<string, string> = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36',
}

/**
 * @description 查有道词典英汉释义，格式化为「音标 + 逐条中文释义 + 词形」的多行文本。
 * @remarks 仅接受单个英文单词；未收录返回空串，网络或状态异常抛错。
 */
export async function youdaoLookup(word: string, signal: AbortSignal): Promise<string> {
  const url = `${YOUDAO_ENDPOINT}?q=${encodeURIComponent(word)}`
  const res = await appFetch(url, { method: 'GET', headers: YOUDAO_HEADERS, signal })
  if (!res.ok)
    throw new Error(`有道词典 HTTP ${res.status}`)
  const data = (await res.json()) as { ec?: YoudaoEc }
  const entry = Array.isArray(data?.ec?.word)
    ? data.ec.word[0]
    : undefined
  if (!entry)
    return ''
  const lines: string[] = []
  const uk = entry.ukphone?.trim()
  const us = entry.usphone?.trim()
  if (uk || us) {
    if (uk && us && uk !== us)
      lines.push(`英[${uk}] 美[${us}]`)
    else lines.push(`[${(uk || us) as string}]`)
  }
  for (const tr of entry.trs ?? []) {
    for (const t of tr.tr ?? []) {
      const i = t.l?.i
      const parts = Array.isArray(i)
        ? i.map(x => String(x ?? ''))
        : i != null
          ? [
              String(i),
            ]
          : []
      const line = parts.join('；').trim()
      if (line)
        lines.push(line)
    }
  }
  for (const w of entry.wfs ?? []) {
    const name = w.wf?.name?.trim()
    const value = w.wf?.value?.trim()
    if (name && value)
      lines.push(`${name}：${value}`)
  }
  return lines.join('\n').trim()
}

/**
 * @description 商业端点批量参数：单批项数、单批合计字符、超限单条切段上限。
 */
interface BatchLimits { items: number, chars: number, oversize: number }

/** DeepL 单请求上限：50 段/30k 请求体，留余量取 40 段/20k，超限单条按 4k 切。 */
const DEEPL_LIMITS: BatchLimits = { items: 40, chars: 20_000, oversize: 4_000 }
/** Azure 单请求上限：100 段/50k 字符，留余量取 50 段/20k，超限单条按 4k 切。 */
const AZURE_LIMITS: BatchLimits = { items: 50, chars: 20_000, oversize: 4_000 }
/** Google Cloud v2 请求合计字符保守上限 4500（官方 5k），超限单条按 1500 切。 */
const GCLOUD_LIMITS: BatchLimits = { items: 40, chars: 4_500, oversize: 1_500 }
/** 阿里云/有道智云单文本上限保守取 4500（官方约 5000），逐条请求。 */
const ALIYUN_MAX_CHARS = 4_500
const YOUDAO_MAX_CHARS = 4_500
/** 腾讯云 TextTranslate 单条上限 2000 字符，逐条请求。 */
const TENCENT_MAX_CHARS = 2_000
/** 火山 TranslateText 单条上限官方 5000，保守取 4500，逐条请求。 */
const VOLCANO_MAX_CHARS = 4_500

/**
 * @description DeepL 端点（v2/translate）：key 以 :fx 结尾为免费额度密钥，走 api-free 域名。
 */
function deeplHost(key: string): string {
  return key.endsWith(':fx')
    ? 'https://api-free.deepl.com'
    : 'https://api.deepl.com'
}

/**
 * @description DeepL 单批请求（POST text 数组，target_lang 固定 ZH=简体中文）。
 */
async function deeplOne(batch: string[], key: string, signal: AbortSignal): Promise<string[]> {
  const res = await appFetch(`${deeplHost(key)}/v2/translate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Authorization': `DeepL-Auth-Key ${key}` },
    body: JSON.stringify({ text: batch, target_lang: 'ZH' }),
    signal,
  })
  if (!res.ok)
    throw new Error(`DeepL HTTP ${res.status}`)
  const data = (await res.json()) as { translations?: Array<{ text?: unknown }> }
  const list = data.translations
  if (!Array.isArray(list) || list.length !== batch.length)
    throw new Error('DeepL 返回形状不符')
  return list.map(t => String(t?.text ?? ''))
}

/**
 * @description Azure Translator v3 单批请求（POST Text 数组；区域头仅区域资源需要，全球资源留空不发）。
 */
async function azureOne(
  batch: string[],
  entry: { key: string, region: string },
  signal: AbortSignal,
): Promise<string[]> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'Ocp-Apim-Subscription-Key': entry.key,
  }
  if (entry.region)
    headers['Ocp-Apim-Subscription-Region'] = entry.region
  const res = await appFetch('https://api.cognitive.microsofttranslator.com/translate?api-version=3.0&to=zh-Hans', {
    method: 'POST',
    headers,
    body: JSON.stringify(batch.map(t => ({ Text: t }))),
    signal,
  })
  if (!res.ok)
    throw new Error(`Azure 翻译 HTTP ${res.status}`)
  const data = (await res.json()) as Array<{ translations?: Array<{ text?: unknown }> }>
  if (!Array.isArray(data) || data.length !== batch.length)
    throw new Error('Azure 翻译返回形状不符')
  return data.map(d => String(d?.translations?.[0]?.text ?? ''))
}

/**
 * @description Google Cloud Translation v2 单批请求（key 走 query 参数；POST q 数组，format=text 保持纯文本不转义）。
 */
async function gcloudOne(batch: string[], key: string, signal: AbortSignal): Promise<string[]> {
  const res = await appFetch(
    `https://translation.googleapis.com/language/translate/v2?key=${encodeURIComponent(key)}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ q: batch, target: GOOGLE_TARGET, format: 'text' }),
      signal,
    },
  )
  if (!res.ok)
    throw new Error(`Google Cloud 翻译 HTTP ${res.status}`)
  const data = (await res.json()) as { data?: { translations?: Array<{ translatedText?: unknown }> } }
  const list = data?.data?.translations
  if (!Array.isArray(list) || list.length !== batch.length)
    throw new Error('Google Cloud 翻译返回形状不符')
  return list.map(t => String(t?.translatedText ?? ''))
}

/**
 * @description 通用多段批量编排：按项数与字符上限分批发请求；超上限单条切段逐条请求后拼回。
 * @remarks 与输入等长；空段不参与请求，原样返回。
 */
async function batchThrough(
  texts: string[],
  limits: BatchLimits,
  one: (batch: string[]) => Promise<string[]>,
  signal: AbortSignal,
): Promise<string[]> {
  const result: string[] = Array.from({ length: texts.length }, () => '')
  let i = 0
  while (i < texts.length) {
    if (signal.aborted)
      throw signal.reason
    if (texts[i].length > limits.chars) {
      const parts: string[] = []
      for (const chunk of splitByChars(texts[i], limits.oversize)) {
        parts.push(chunk.trim()
          ? (await one([chunk]))[0] ?? ''
          : chunk)
      }
      result[i] = parts.join('')
      i++
      continue
    }
    const idx: number[] = []
    let chars = 0
    while (
      i < texts.length
      && idx.length < limits.items
      && texts[i].length <= limits.chars
      && (idx.length === 0 || chars + texts[i].length <= limits.chars)
    ) {
      idx.push(i)
      chars += texts[i].length
      i++
    }
    const out = await one(idx.map(k => texts[k]))
    out.forEach((t, n) => {
      result[idx[n]] = t
    })
  }
  return result
}

/**
 * @description 阿里云 HMAC-SHA256 十六进制摘要。
 */
function hmacSha256Hex(secret: string, s: string): string {
  return createHmac('sha256', secret).update(s, 'utf8').digest('hex')
}

/**
 * @description HMAC-SHA256 摘要（Buffer 形态，供签名密钥逐层派生链式使用）。
 * @param key 密钥（字符串或上一层派生的 Buffer）。
 * @param s 待摘要内容。
 */
function hmacBuf(key: string | Buffer, s: string): Buffer {
  return createHmac('sha256', key).update(s, 'utf8').digest()
}

/**
 * @description 阿里云机器翻译通用版单条请求（RPC POST 表单，V3 ACS3-HMAC-SHA256 请求头签名）。
 * @remarks 签名要素：CanonicalRequest = 方法 + 规范化 URI(/) + 空 query + 规范化头 + 签名头清单
 *   + 请求体 SHA256；Action/Version 与业务参数全在表单体，CanonicalQueryString 为空。
 */
async function aliyunOne(
  text: string,
  entry: { accessKeyId: string, accessKeySecret: string },
  signal: AbortSignal,
): Promise<string> {
  const body = new URLSearchParams({
    Action: 'TranslateGeneral',
    Version: '2018-10-12',
    FormatType: 'text',
    SourceLanguage: 'auto',
    TargetLanguage: 'zh',
    Scene: 'general',
    SourceText: text,
  })
    .toString()
    .replace(/\+/g, '%20')
  const headers: Record<string, string> = {
    'host': 'mt.aliyuncs.com',
    'content-type': 'application/x-www-form-urlencoded',
    'x-acs-action': 'TranslateGeneral',
    'x-acs-version': '2018-10-12',
    'x-acs-date': `${new Date().toISOString().slice(0, 19)}Z`,
    'x-acs-signature-nonce': randomUUID(),
  }
  const signedNames = Object.keys(headers).sort()
  const canonicalRequest = [
    'POST',
    '/',
    '',
    signedNames.map(n => `${n}:${headers[n].trim()}\n`).join(''),
    signedNames.join(';'),
    createHash('sha256').update(body, 'utf8').digest('hex'),
  ].join('\n')
  const stringToSign = `ACS3-HMAC-SHA256\n${createHash('sha256').update(canonicalRequest, 'utf8').digest('hex')}`
  const signature = hmacSha256Hex(entry.accessKeySecret, stringToSign)
  const res = await appFetch('https://mt.aliyuncs.com/', {
    method: 'POST',
    headers: {
      ...headers,
      Authorization: `ACS3-HMAC-SHA256 Credential=${entry.accessKeyId}, SignedHeaders=${signedNames.join(';')}, Signature=${signature}`,
    },
    body,
    signal,
  })
  if (!res.ok) {
    const raw = await res.text().catch(() => '')
    let msg = ''
    try {
      msg = String((JSON.parse(raw) as { Message?: unknown }).Message ?? '')
    }
    catch {
      /* 非 JSON 错误体保持空 */
    }
    throw new Error(`阿里云翻译 HTTP ${res.status}${msg
      ? `：${msg}`
      : ''}`)
  }
  const data = (await res.json()) as {
    Data?: { Translated?: unknown }
    Code?: unknown
    Message?: unknown
  }
  if (data.Code)
    throw new Error(`阿里云翻译错误 ${String(data.Code)}：${String(data.Message ?? '')}`)
  const out = String(data?.Data?.Translated ?? '')
  if (!out.trim())
    throw new Error('阿里云翻译返回空结果')
  return out
}

/**
 * @description 阿里云翻译：逐条请求（RFC3986 编码的表单体），超限单条切段拼回。
 */
async function translateAliyun(
  texts: string[],
  entry: { accessKeyId: string, accessKeySecret: string },
  signal: AbortSignal,
): Promise<string[]> {
  const out: string[] = []
  for (const raw of texts) {
    if (signal.aborted)
      throw signal.reason
    const parts: string[] = []
    for (const chunk of splitByChars(raw, ALIYUN_MAX_CHARS)) {
      parts.push(chunk.trim()
        ? await aliyunOne(chunk, entry, signal)
        : chunk)
    }
    out.push(parts.join(''))
  }
  return out
}

/**
 * @description 有道智云 v3 签名的 input 截断：q 超 20 字符取前 10 + 总长 + 后 10（官方规则）。
 */
function youdaoTruncate(q: string): string {
  return q.length > 20
    ? `${q.slice(0, 10)}${q.length}${q.slice(-10)}`
    : q
}

/**
 * @description 有道智云单条请求（POST 表单，signType=v3：SHA256(appKey+截断q+salt+curtime+密钥)）。
 * @remarks errorCode 为字符串："0" 成功；translation 数组按句拆分，拼接后返回；单请求约 5000 字符上限。
 */
async function youdaoOne(
  text: string,
  entry: { appKey: string, appSecret: string },
  signal: AbortSignal,
): Promise<string> {
  const salt = randomUUID()
  const curtime = String(Math.floor(Date.now() / 1000))
  const sign = createHash('sha256')
    .update(entry.appKey + youdaoTruncate(text) + salt + curtime + entry.appSecret, 'utf8')
    .digest('hex')
  const body = new URLSearchParams({
    q: text,
    from: 'auto',
    to: 'zh',
    appKey: entry.appKey,
    salt,
    curtime,
    signType: 'v3',
    sign,
  }).toString()
  const res = await appFetch('https://openapi.youdao.com/api', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
    signal,
  })
  if (!res.ok)
    throw new Error(`有道智云 HTTP ${res.status}`)
  const data = (await res.json()) as { errorCode?: unknown, translation?: unknown }
  const code = String(data?.errorCode ?? '')
  if (code !== '0')
    throw new Error(`有道智云错误码 ${code || '未知'}（含义见有道智云错误码文档）`)
  const list = Array.isArray(data.translation)
    ? (data.translation as unknown[])
    : []
  const out = list.map(t => String(t ?? '')).join('')
  if (!out.trim())
    throw new Error('有道智云返回空结果')
  return out
}

/**
 * @description 有道智云翻译：逐条请求，超限单条切段拼回。
 */
async function translateYoudaoZhiyun(
  texts: string[],
  entry: { appKey: string, appSecret: string },
  signal: AbortSignal,
): Promise<string[]> {
  const out: string[] = []
  for (const raw of texts) {
    if (signal.aborted)
      throw signal.reason
    const parts: string[] = []
    for (const chunk of splitByChars(raw, YOUDAO_MAX_CHARS)) {
      parts.push(chunk.trim()
        ? await youdaoOne(chunk, entry, signal)
        : chunk)
    }
    out.push(parts.join(''))
  }
  return out
}

/**
 * @description 腾讯云 TextTranslate 单条请求（POST JSON）：TC3-HMAC-SHA256 请求头签名，签名头仅
 *   content-type/host/x-tc-action（Action 值小写），与官方 demo 一致；Region 固定 ap-guangzhou。
 * @remarks TextTranslateBatch 已退市，不做批量；单条上限 2000 字符由切段常量保证。
 */
async function tencentOne(
  text: string,
  entry: { secretId: string, secretKey: string },
  signal: AbortSignal,
): Promise<string> {
  const body = JSON.stringify({
    SourceText: text,
    Source: 'auto',
    Target: 'zh',
    ProjectId: 0,
  })
  const ts = Math.floor(Date.now() / 1000)
  const date = new Date(ts * 1000).toISOString().slice(0, 10)
  const canonicalHeaders
    = 'content-type:application/json; charset=utf-8\nhost:tmt.tencentcloudapi.com\nx-tc-action:texttranslate\n'
  const signedHeaders = 'content-type;host;x-tc-action'
  const canonicalRequest = [
    'POST',
    '/',
    '',
    canonicalHeaders,
    signedHeaders,
    createHash('sha256').update(body, 'utf8').digest('hex'),
  ].join('\n')
  const stringToSign = [
    'TC3-HMAC-SHA256',
    String(ts),
    `${date}/tmt/tc3_request`,
    createHash('sha256').update(canonicalRequest, 'utf8').digest('hex'),
  ].join('\n')
  const kDate = hmacBuf(`TC3${entry.secretKey}`, date)
  const kService = hmacBuf(kDate, 'tmt')
  const kSigning = hmacBuf(kService, 'tc3_request')
  const signature = hmacBuf(kSigning, stringToSign).toString('hex')
  const res = await appFetch('https://tmt.tencentcloudapi.com/', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'X-TC-Action': 'TextTranslate',
      'X-TC-Version': '2018-03-21',
      'X-TC-Region': 'ap-guangzhou',
      'X-TC-Timestamp': String(ts),
      'Authorization': `TC3-HMAC-SHA256 Credential=${entry.secretId}/${date}/tmt/tc3_request, SignedHeaders=${signedHeaders}, Signature=${signature}`,
    },
    body,
    signal,
  })
  if (!res.ok) {
    const raw = await res.text().catch(() => '')
    let msg = ''
    try {
      msg = String((JSON.parse(raw) as { Message?: unknown }).Message ?? '')
    }
    catch {
      /* 非 JSON 错误体保持空 */
    }
    throw new Error(`腾讯云翻译 HTTP ${res.status}${msg
      ? `：${msg}`
      : ''}`)
  }
  const data = (await res.json()) as {
    Response?: { TargetText?: unknown, Error?: { Code?: unknown, Message?: unknown } }
  }
  const err = data.Response?.Error
  if (err)
    throw new Error(`腾讯云翻译错误 ${String(err.Code ?? '')}：${String(err.Message ?? '')}`)
  const out = String(data.Response?.TargetText ?? '')
  if (!out.trim())
    throw new Error('腾讯云翻译返回空结果')
  return out
}

/**
 * @description 腾讯云翻译：逐条请求，超限单条切段拼回。
 */
async function translateTencent(
  texts: string[],
  entry: { secretId: string, secretKey: string },
  signal: AbortSignal,
): Promise<string[]> {
  const out: string[] = []
  for (const raw of texts) {
    if (signal.aborted)
      throw signal.reason
    const parts: string[] = []
    for (const chunk of splitByChars(raw, TENCENT_MAX_CHARS)) {
      parts.push(chunk.trim()
        ? await tencentOne(chunk, entry, signal)
        : chunk)
    }
    out.push(parts.join(''))
  }
  return out
}

/**
 * @description 火山引擎 TranslateText 单条请求（POST JSON，Action/Version 走 query）：
 *   V4 HMAC-SHA256 请求头签名（X-Date/X-Content-Sha256/X-Content-Type 参与），scope 固定
 *   cn-north-1/translate；SourceLanguage 不传即自动检测。
 */
async function volcanoOne(
  text: string,
  entry: { accessKeyId: string, accessKeySecret: string },
  signal: AbortSignal,
): Promise<string> {
  const body = JSON.stringify({ Text: text, TargetLanguage: 'zh' })
  const xDate = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '')
  const date = xDate.slice(0, 8)
  const query = 'Action=TranslateText&Version=2020-06-01'
  const bodyHash = createHash('sha256').update(body, 'utf8').digest('hex')
  const canonicalHeaders
    = `host:open.volcengineapi.com\nx-content-sha256:${bodyHash}\nx-content-type:application/json\nx-date:${xDate}\n`
  const signedHeaders = 'host;x-content-sha256;x-content-type;x-date'
  const canonicalRequest = [
    'POST',
    '/',
    query,
    canonicalHeaders,
    signedHeaders,
    bodyHash,
  ].join('\n')
  const scope = `${date}/cn-north-1/translate/request`
  const stringToSign = [
    'HMAC-SHA256',
    xDate,
    scope,
    createHash('sha256').update(canonicalRequest, 'utf8').digest('hex'),
  ].join('\n')
  const kDate = hmacBuf(entry.accessKeySecret, date)
  const kRegion = hmacBuf(kDate, 'cn-north-1')
  const kService = hmacBuf(kRegion, 'translate')
  const kSigning = hmacBuf(kService, 'request')
  const signature = hmacBuf(kSigning, stringToSign).toString('hex')
  const res = await appFetch(`https://open.volcengineapi.com/?${query}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Date': xDate,
      'X-Content-Sha256': bodyHash,
      'X-Content-Type': 'application/json',
      'Authorization': `HMAC-SHA256 Credential=${entry.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
    },
    body,
    signal,
  })
  if (!res.ok) {
    const raw = await res.text().catch(() => '')
    let msg = ''
    try {
      msg = String((JSON.parse(raw) as { Message?: unknown }).Message ?? '')
    }
    catch {
      /* 非 JSON 错误体保持空 */
    }
    throw new Error(`火山翻译 HTTP ${res.status}${msg
      ? `：${msg}`
      : ''}`)
  }
  const data = (await res.json()) as {
    Result?: { Translation?: unknown }
    ResponseMetadata?: { Error?: { Code?: unknown, Message?: unknown } }
  }
  const err = data.ResponseMetadata?.Error
  if (err)
    throw new Error(`火山翻译错误 ${String(err.Code ?? '')}：${String(err.Message ?? '')}`)
  const out = String(data.Result?.Translation ?? '')
  if (!out.trim())
    throw new Error('火山翻译返回空结果')
  return out
}

/**
 * @description 火山翻译：逐条请求，超限单条切段拼回。
 */
async function translateVolcano(
  texts: string[],
  entry: { accessKeyId: string, accessKeySecret: string },
  signal: AbortSignal,
): Promise<string[]> {
  const out: string[] = []
  for (const raw of texts) {
    if (signal.aborted)
      throw signal.reason
    const parts: string[] = []
    for (const chunk of splitByChars(raw, VOLCANO_MAX_CHARS)) {
      parts.push(chunk.trim()
        ? await volcanoOne(chunk, entry, signal)
        : chunk)
    }
    out.push(parts.join(''))
  }
  return out
}

/**
 * @description 商业引擎分发：按引擎取齐备凭证条目并路由到对应实现；凭证缺失抛错（空表不应到达此处，
 *   resolveTranslateChoice 已拦截）。
 */
async function translateCommercial(
  engine: CommercialTranslateEngine,
  cfgs: TranslateCommercialCfgs,
  texts: string[],
  signal: AbortSignal,
): Promise<string[]> {
  switch (engine) {
    case 'deepl': {
      const entry = cfgs.deepl
      if (!entry?.key)
        throw new Error('DeepL 密钥未配置')
      return batchThrough(texts, DEEPL_LIMITS, batch => deeplOne(batch, entry.key, signal), signal)
    }
    case 'azure': {
      const entry = cfgs.azure
      if (!entry?.key)
        throw new Error('Azure 密钥未配置')
      return batchThrough(texts, AZURE_LIMITS, batch => azureOne(batch, entry, signal), signal)
    }
    case 'google-cloud': {
      const entry = cfgs['google-cloud']
      if (!entry?.key)
        throw new Error('Google Cloud 密钥未配置')
      return batchThrough(texts, GCLOUD_LIMITS, batch => gcloudOne(batch, entry.key, signal), signal)
    }
    case 'aliyun': {
      const entry = cfgs.aliyun
      if (!entry?.accessKeyId || !entry.accessKeySecret)
        throw new Error('阿里云 AccessKey 未配置')
      return translateAliyun(texts, entry, signal)
    }
    case 'tencent': {
      const entry = cfgs.tencent
      if (!entry?.secretId || !entry.secretKey)
        throw new Error('腾讯云 SecretId 与 SecretKey 未配置')
      return translateTencent(texts, entry, signal)
    }
    case 'volcano': {
      const entry = cfgs.volcano
      if (!entry?.accessKeyId || !entry.accessKeySecret)
        throw new Error('火山 AccessKey 未配置')
      return translateVolcano(texts, entry, signal)
    }
    case 'youdao-zhiyun': {
      const entry = cfgs['youdao-zhiyun']
      if (!entry?.appKey || !entry.appSecret)
        throw new Error('有道智云应用 ID 与密钥未配置')
      return translateYoudaoZhiyun(texts, entry, signal)
    }
  }
}

/**
 * @description 商业引擎连接测试：固定单句试译，返回译文（凭证卡测试连接调用，消耗极少量额度）。
 * @param engine 商业引擎值。
 * @param commercialRaw settings.translateCommercial 原值（含正在编辑的草稿字段时由调用方先落盘）。
 * @param signal 中止信号。
 * @returns 试译文本。
 */
export async function commercialEngineTest(
  engine: CommercialTranslateEngine,
  commercialRaw: unknown,
  signal: AbortSignal,
): Promise<string> {
  const out = await translateCommercial(engine, commercialCfgsOf(commercialRaw), ['hello'], signal)
  return out[0] ?? ''
}

/**
 * @description 按引擎翻译一组块文本，返回与输入等长的译文数组；失败返回 null（整页保原文）。
 *   openai-compat 走用户配置端点、index-translate 走固定公网端点（同为 LLM 批翻译，
 *   术语表 glossaryMd 与 ctx 生效）；google/bing 与商业引擎忽略术语与上下文，走各自端点。
 *   取消信号触发时抛出中止原因；strict 为 true 时任何错误都向上抛（划词要真实报错）。
 * @param engine 选用的翻译引擎。
 * @param cfg LLM 引擎配置。
 * @param items 待翻译的文本块。
 * @param glossaryMd 本次翻译使用的术语表 Markdown。
 * @param commercial 商业引擎凭证表（仅商业引擎消费；resolveTranslateChoice 解析整表透传）。
 * @param signal 中止信号。
 * @param strict 是否在失败时抛出原始错误。
 */
export async function translateByEngine(
  engine: TranslateEngine,
  cfg: TranslateLlmConfig,
  items: TranslateLlmItem[],
  glossaryMd: string,
  commercial: TranslateCommercialCfgs,
  signal: AbortSignal,
  strict = false,
): Promise<string[] | null> {
  // strict 透传进 LLM 批翻译：划词场景失败原因（401/网络错）必须上抛，笼统 null 会吞掉真实错误
  if (engine === 'openai-compat')
    return translateBatch(cfg, items, glossaryMd, signal, strict)
  if (engine === 'index-translate')
    return translateBatch(INDEX_CFG, items, glossaryMd, signal, strict)
  const texts = items.map(it => it.text)
  try {
    if (isCommercialTranslateEngine(engine))
      return await translateCommercial(engine, commercial, texts, signal)
    return engine === 'google'
      ? await translateGoogle(texts, signal)
      : await translateBing(texts, signal)
  }
  catch (err) {
    if (signal.aborted || strict)
      throw err
    return null
  }
}
