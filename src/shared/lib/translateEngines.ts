/**
 * @description 翻译引擎值域单一事实源：内置免费引擎选项表 + 商业引擎（BYOK 凭证）选项表 + 用户模型档案
 * （settings.translateProfiles）与商业凭证（settings.translateCommercial）的类型与读侧校验。
 * renderer 引擎下拉与主进程场景值解析共用本模块，禁止各侧手抄选项。
 * 内置免费翻译引擎值（无需配置即可用；用户档案以外的全部合法场景值）。
 */

export const BUILTIN_TRANSLATE_ENGINE_VALUES = ['index-translate', 'google', 'bing'] as const

export type BuiltinTranslateEngine = (typeof BUILTIN_TRANSLATE_ENGINE_VALUES)[number]

/** 商业翻译引擎值（BYOK：须先在设置页配置凭证，配置齐备后才进入场景下拉）。 */
export const COMMERCIAL_ENGINE_VALUES = [
  'deepl',
  'azure',
  'google-cloud',
  'aliyun',
  'tencent',
  'volcano',
  'youdao-zhiyun',
] as const

export type CommercialTranslateEngine = (typeof COMMERCIAL_ENGINE_VALUES)[number]

/** 单词翻译附加引擎值（仅处理单个英文单词，不出现在 PDF/句子选项中）。 */
export const WORD_ENGINE_EXTRA_VALUES = ['dictionary', 'datamuse', 'youdao'] as const

export type WordEngineExtra = (typeof WORD_ENGINE_EXTRA_VALUES)[number]

/** PDF/句子翻译下拉的内置免费引擎选项（顺序即展示顺序）。 */
export const TRANSLATE_ENGINE_OPTIONS: ReadonlyArray<{ value: BuiltinTranslateEngine, label: string }> = [
  { value: 'index-translate', label: 'Index-Translate' },
  { value: 'google', label: '谷歌' },
  { value: 'bing', label: '必应' },
]

/** PDF/句子/单词翻译下拉的商业引擎选项（顺序即展示顺序；是否出现由凭证是否齐备决定）。 */
export const COMMERCIAL_ENGINE_OPTIONS: ReadonlyArray<{ value: CommercialTranslateEngine, label: string }> = [
  { value: 'deepl', label: 'DeepL' },
  { value: 'azure', label: 'Azure 翻译' },
  { value: 'google-cloud', label: 'Google Cloud' },
  { value: 'aliyun', label: '阿里云翻译' },
  { value: 'tencent', label: '腾讯云翻译' },
  { value: 'volcano', label: '火山翻译' },
  { value: 'youdao-zhiyun', label: '有道智云' },
]

/** 单词翻译下拉在翻译引擎之外的附加选项。 */
export const WORD_ENGINE_EXTRA_OPTIONS: ReadonlyArray<{ value: WordEngineExtra, label: string }> = [
  { value: 'dictionary', label: 'Dictionary' },
  { value: 'datamuse', label: 'Datamuse' },
  { value: 'youdao', label: '有道词典' },
]

/**
 * @description 商业引擎凭证明细字段表（renderer 凭证卡展开详情按此渲染，主进程校验同源）。
 */
export const COMMERCIAL_ENGINE_FIELDS: {
  [E in CommercialTranslateEngine]: ReadonlyArray<{
    key: keyof NonNullable<TranslateCommercialCfgs[E]> & string
    label: string
    placeholder: string
    secret?: boolean
    /** 可选字段（留空合法，不参与齐备性判定）。 */
    optional?: boolean
  }>;
} = {
  'deepl': [
    {
      key: 'key',
      label: '密钥',
      placeholder: '免费密钥以 :fx 结尾',
      secret: true,
    },
  ],
  'azure': [
    {
      key: 'key',
      label: '密钥',
      placeholder: 'Azure 门户「翻译」资源密钥',
      secret: true,
    },
    {
      key: 'region',
      label: '区域',
      placeholder: '全球资源留空，如 japaneast',
      optional: true,
    },
  ],
  'google-cloud': [
    {
      key: 'key',
      label: 'API 密钥',
      placeholder: 'GCP 凭据 API 密钥',
      secret: true,
    },
  ],
  'aliyun': [
    { key: 'accessKeyId', label: 'AccessKey ID', placeholder: 'RAM 访问密钥 ID' },
    {
      key: 'accessKeySecret',
      label: 'AccessKey Secret',
      placeholder: 'RAM 访问密钥 Secret',
      secret: true,
    },
  ],
  'tencent': [
    { key: 'secretId', label: 'Secret ID', placeholder: '腾讯云 API 密钥 SecretId' },
    {
      key: 'secretKey',
      label: 'Secret Key',
      placeholder: '腾讯云 API 密钥 SecretKey',
      secret: true,
    },
  ],
  'volcano': [
    { key: 'accessKeyId', label: 'AccessKey ID', placeholder: '火山引擎 AccessKey ID' },
    {
      key: 'accessKeySecret',
      label: 'Secret AccessKey',
      placeholder: '火山引擎 Secret AccessKey',
      secret: true,
    },
  ],
  'youdao-zhiyun': [
    { key: 'appKey', label: '应用 ID', placeholder: '有道智云控制台应用 ID' },
    {
      key: 'appSecret',
      label: '应用密钥',
      placeholder: '有道智云控制台应用密钥',
      secret: true,
    },
  ],
}

/** 每张凭证卡的补充说明（与字段表同源渲染）。 */
export const COMMERCIAL_ENGINE_HINTS: { [E in CommercialTranslateEngine]: string } = {
  'deepl': '免费额度密钥以 :fx 结尾，自动走免费端点；付费计划需 DeepL 支持地区的银行卡。',
  'azure': '免费档每月 200 万字符；大陆可直连。',
  'google-cloud': '免费档每月 50 万字符；大陆直连不通，需在设置里配置代理。',
  'aliyun': '需先开通机器翻译服务并创建 RAM 访问密钥。',
  'tencent': '免费资源包按月发放；2026 年 10 月起新用户不再发放免费资源包。',
  'volcano': '需开通智能翻译服务并创建 AccessKey；免费试用额度以控制台为准。',
  'youdao-zhiyun': '网易有道官方翻译 API；新户一次性体验金 50~100 元，无循环免费档。',
}

/**
 * @description 商业引擎凭证表：settings.translateCommercial 的存储形状。按引擎键存字段包，
 *   用户正在编辑的不完整条目也原样存放，读侧经 commercialCfgsOf 剔除后再进下拉/分发。
 */
export type TranslateCommercialCfgs = Partial<{
  'deepl': { key: string }
  'azure': { key: string, region: string }
  'google-cloud': { key: string }
  'aliyun': { accessKeyId: string, accessKeySecret: string }
  'tencent': { secretId: string, secretKey: string }
  'volcano': { accessKeyId: string, accessKeySecret: string }
  'youdao-zhiyun': { appKey: string, appSecret: string }
}>

/**
 * @description 读侧校验：settings.translateCommercial 按不可信输入处理——字段按 COMMERCIAL_ENGINE_FIELDS
 *   清单提取字符串并去首尾空白，必填字段（optional 除外）非空才保留条目。
 * @param v settings.translateCommercial 原值。
 * @returns 凭证齐备的条目表（可能为空对象）。
 * @remarks 齐备即可用：本函数返回表中的键就是「已配置引擎」，场景下拉与主进程分发据此判定。
 */
export function commercialCfgsOf(v: unknown): TranslateCommercialCfgs {
  if (!v || typeof v !== 'object')
    return {}
  const rec = v as Record<string, unknown>
  const out: TranslateCommercialCfgs = {}
  for (const engine of COMMERCIAL_ENGINE_VALUES) {
    const fields = COMMERCIAL_ENGINE_FIELDS[engine]
    const raw = rec[engine]
    if (!raw || typeof raw !== 'object')
      continue
    const src = raw as Record<string, unknown>
    const entry: Record<string, string> = {}
    let complete = true
    for (const f of fields) {
      const val = typeof src[f.key] === 'string'
        ? (src[f.key] as string).trim()
        : ''
      entry[f.key] = val
      if (!val && !f.optional)
        complete = false
    }
    if (complete)
      (out as Record<string, unknown>)[engine] = entry
  }
  return out
}

/**
 * @description 读侧形状归一:settings.translateCommercial 按不可信输入处理,提取各引擎字段字符串
 *   并去首尾空白,不过滤齐备性——半配置条目原样保留,供设置页草稿编辑,避免整表回写时抹掉其他引擎的半配置凭证。
 * @param v settings.translateCommercial 原值。
 * @returns 全量条目表(可用引擎判定走 commercialCfgsOf)。
 */
export function commercialRawOf(v: unknown): TranslateCommercialCfgs {
  if (!v || typeof v !== 'object')
    return {}
  const rec = v as Record<string, unknown>
  const out: TranslateCommercialCfgs = {}
  for (const engine of COMMERCIAL_ENGINE_VALUES) {
    const fields = COMMERCIAL_ENGINE_FIELDS[engine]
    const raw = rec[engine]
    if (!raw || typeof raw !== 'object')
      continue
    const src = raw as Record<string, unknown>
    const entry: Record<string, string> = {}
    for (const f of fields) {
      entry[f.key] = typeof src[f.key] === 'string'
        ? (src[f.key] as string).trim()
        : ''
    }
    ;(out as Record<string, unknown>)[engine] = entry
  }
  return out
}

/**
 * @description 用户模型档案：OpenAI 兼容端点的具名配置，三个翻译场景可各自绑定其一。
 *   key 允许为空（免鉴权端点）。
 */
export interface TranslateProfile {
  /** 档案 id（场景键以此值为绑定凭据，档案删除后绑定失配） */
  id: string
  /** 展示名（空时界面回落用模型名） */
  name: string
  /** OpenAI 兼容端点根地址（以 /v1 结尾） */
  baseUrl: string
  /** API Key（明文存设备本地行，不随库同步） */
  key: string
  /** 模型名 */
  model: string
}

/**
 * @description 读侧校验：settings 的 translateProfiles 按不可信输入处理，结构不合或缺
 *   id/baseUrl/model 的条目剔除，字符串字段去首尾空白。
 * @param v settings.translateProfiles 原值。
 * @returns 合法档案数组（可能为空）。
 */
export function profilesOf(v: unknown): TranslateProfile[] {
  if (!Array.isArray(v))
    return []
  const out: TranslateProfile[] = []
  for (const item of v) {
    if (!item || typeof item !== 'object')
      continue
    const rec = item as Record<string, unknown>
    const id = typeof rec.id === 'string'
      ? rec.id.trim()
      : ''
    const baseUrl = typeof rec.baseUrl === 'string'
      ? rec.baseUrl.trim()
      : ''
    const model = typeof rec.model === 'string'
      ? rec.model.trim()
      : ''
    if (!id || !baseUrl || !model)
      continue
    out.push({
      id,
      name: typeof rec.name === 'string'
        ? rec.name.trim()
        : '',
      baseUrl,
      key: typeof rec.key === 'string'
        ? rec.key.trim()
        : '',
      model,
    })
  }
  return out
}

/**
 * @description 判定场景值是否为内置引擎值（档案 id 之外的全部合法选择）。
 */
export function isBuiltinTranslateEngine(v: unknown): v is BuiltinTranslateEngine {
  return (BUILTIN_TRANSLATE_ENGINE_VALUES as readonly unknown[]).includes(v)
}

/**
 * @description 判定场景值是否为商业引擎值（须先配置凭证，齐备性由 commercialCfgsOf 结果决定）。
 */
export function isCommercialTranslateEngine(v: unknown): v is CommercialTranslateEngine {
  return (COMMERCIAL_ENGINE_VALUES as readonly unknown[]).includes(v)
}

/**
 * @description 判定场景值是否为词典类单词引擎（仅单词翻译场景放行）。
 */
export function isWordEngineExtra(v: unknown): v is WordEngineExtra {
  return (WORD_ENGINE_EXTRA_VALUES as readonly unknown[]).includes(v)
}
