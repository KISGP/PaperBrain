import type { Core } from '../../infra/core'
import type { DbHandle, Json } from '../../infra/db/client'
import { normalizeDoi } from '@shared/arxiv/domain'
import {
  normalizeOnnxGpuDeviceId,
  normalizeOnnxInferenceDevice,
} from '@shared/lib/inferenceDevice'
import {
  DETECT_CONCURRENCY,
  EXTRACT_CONCURRENCY,
  LATEX_PREVIEW_RETENTION_DEFAULT,
  SEARCH_CACHE_TTL_DEF,
} from '@shared/lib/settingsMeta'
import { SEARCH_API_KEY_SETTINGS } from '@shared/search/net/keys'
// 设置域：账号偏好行（server key=account）与设备偏好行（local key=app）双行 JSON + 条目判重。
// 键按 ACCOUNT_SETTING_KEYS 归属：账号偏好随 server.sqlite 同步，设备偏好（API Key/代理/引擎路径/并发等）永不离开本机。
import { eq, sql } from 'drizzle-orm'
import { papers, settings } from '../../infra/db/drizzle'

/**
 * @description 账号偏好键清单（settings 拆行的唯一事实源）：随 server.sqlite 同步；清单外的键一律设备侧。
 */
export const ACCOUNT_SETTING_KEYS = [
  'theme',
  'pdfTranslateEngine',
  'wordTranslateEngine',
  'sentenceTranslateEngine',
  'agentPresets',
  'rssFilter',
  'searchSources',
] as const

/**
 * @description server.sqlite settings 行键（账号偏好整包）。
 */
const ACCOUNT_ROW_KEY = 'account'

/**
 * @description local.sqlite settings 行键（设备偏好整包）。
 */
const DEVICE_ROW_KEY = 'app'

/**
 * @description 读全量设置（缺省值 ∪ server 账号偏好行 ∪ local 设备偏好行，后写者覆盖同键）。
 * @param core 存储上下文（两库句柄）。
 * @returns 合并后的全量设置。
 */
export function getSettings(core: Core): Json {
  const merged: Json = {
    [SEARCH_API_KEY_SETTINGS.elsevier]: '',
    [SEARCH_API_KEY_SETTINGS.pubmed]: '',
    [SEARCH_API_KEY_SETTINGS.openalex]: '',
    autoDownloadPdf: false,
    showSyncButton: false,
    zoteroConnectorEnabled: true,
    attachmentDeleteWarn: true,
    hideAppLogo: false,
    // 论文列表布局：table（表格）/ card（卡片）
    listLayout: 'table',
    // 论文列表允许同时展开多篇附件。
    listMultiExpand: true,
    // 圆角面板：内容面板内缩成圆角卡片（默认关闭）
    roundedPanels: false,
    // 侧栏展开宽度（rem，可在 12.5–36 之间拖动调整）
    railWidth: '12.5rem',
    searchCacheTtl: SEARCH_CACHE_TTL_DEF,
    uiFont: '',
    uiFontSize: 16,
    uiMotion: 'system',
    annotationColors: [],
    mdShortcuts: {},
    // 提取池：区域渲染/业务提取并行工作进程数（1–4）
    extractConcurrency: EXTRACT_CONCURRENCY.def,
    // 检测池：版面检测并行工作进程数（1–4）
    detectConcurrency: DETECT_CONCURRENCY.def,
    onnxInferenceDevice: 'cpu',
    onnxGpuDeviceId: 0,
    // 自动提取开关：新入库与启动补缺的默认产物（手动「重新提取」不受此限）
    autoExtractFigures: true,
    autoExtractReferences: true,
    // 翻译模型档案（含 Key 明文，用户定案）：设备本地行，不随库同步；结构见 shared/lib/translateEngines
    translateProfiles: [],
    // 商业翻译引擎凭证（含 Key 明文）：设备本地行，不随库同步；按引擎键存字段包，
    // 正在编辑的不完整条目也存放，读侧经 commercialCfgsOf 剔除后再进下拉/分发
    translateCommercial: {},
    // PDF 翻译引擎：整篇翻译管线专用，值为内置引擎或模型档案 id（index-translate | google | bing | <profileId>）
    pdfTranslateEngine: 'index-translate',
    // 单词翻译引擎：划词判定为单个英文单词时使用，可含词典 dictionary 与相关词 datamuse
    wordTranslateEngine: 'bing',
    // 句子翻译引擎：划词短语/整句与 RSS 条目摘要共用（词典/相关词不支持句子）
    sentenceTranslateEngine: 'bing',
    // RSS 内容过滤：按正则隐藏标题或摘要命中的条目（不区分大小写），正则非空即自动生效
    rssFilter: { regexes: [] },
    // 应用级 HTTP/SOCKS5 代理（留空=跟随系统代理）
    proxy: '',
    // 翻译并发闸：全局 LLM 请求同时上限（1–8，跨论文共享）
    translateConcurrency: 4,
    // 翻译缓存有效期（分钟，0=永不过期；读取侧过期不命中，应用启动时物理清扫）
    translateCacheTtl: 30,
    latexEngineDir: '',
    latexCacheDir: '',
    latexPreviewRetentionDays: LATEX_PREVIEW_RETENTION_DEFAULT,
  }
  const accountRow = core.handle.db
    .select({ value: settings.value })
    .from(settings)
    .where(eq(settings.key, ACCOUNT_ROW_KEY))
    .get()
  const deviceRow = core.localHandle.db
    .select({ value: settings.value })
    .from(settings)
    .where(eq(settings.key, DEVICE_ROW_KEY))
    .get()
  for (const row of [accountRow, deviceRow]) {
    if (!row?.value)
      continue
    try {
      Object.assign(merged, JSON.parse(row.value) as Json)
    }
    catch {
      /* 存量值损坏则用默认 */
    }
  }
  merged.onnxInferenceDevice = normalizeOnnxInferenceDevice(merged.onnxInferenceDevice)
  merged.onnxGpuDeviceId = normalizeOnnxGpuDeviceId(merged.onnxGpuDeviceId)
  return merged
}

/**
 * @description 保存设置（patch 合并语义）：按 ACCOUNT_SETTING_KEYS 把 patch 拆到两行，各自与现值合并后落库——
 *  渲染层只传变更键，双窗并发写不同键互不覆盖（读-改-写整包会让后写者把并发改过的其他键回滚）。
 * @param core 存储上下文（两库句柄）。
 * @param patch 变更键值包。
 * @returns 恒 true（IPC 返回语义兼容）。
 */
export function saveSettings(core: Core, patch: Json): boolean {
  const accountPatch: Json = {}
  const devicePatch: Json = {}
  for (const [k, v] of Object.entries(patch)) {
    if ((ACCOUNT_SETTING_KEYS as readonly string[]).includes(k))
      accountPatch[k] = v
    else devicePatch[k] = v
  }
  writeSettingsRow(core.handle, ACCOUNT_ROW_KEY, accountPatch)
  writeSettingsRow(core.localHandle, DEVICE_ROW_KEY, devicePatch)
  return true
}

/**
 * @description 单行合并写入：现值 JSON ∪ patch 后 upsert（patch 为空键时不落库）。
 * @param handle 目标库句柄（settings 表所在库）。
 * @param key 行键（account / app）。
 * @param patch 变更键值包。
 */
function writeSettingsRow(handle: DbHandle, key: string, patch: Json): void {
  if (!Object.keys(patch).length)
    return
  let current: Json = {}
  const row = handle.db
    .select({ value: settings.value })
    .from(settings)
    .where(eq(settings.key, key))
    .get()
  if (row?.value) {
    try {
      current = JSON.parse(row.value) as Json
    }
    catch {
      /* 存量值损坏则按空合并 */
    }
  }
  const serialized = JSON.stringify({
    ...current,
    ...patch,
  })
  handle.db
    .insert(settings)
    .values({ key, value: serialized })
    .onConflictDoUpdate({
      target: settings.key,
      set: { value: serialized },
    })
    .run()
}

/**
 * @description 按 DOI 优先、标题兜底查找重复论文。
 * @param handle 数据库句柄。
 * @param doi 原始 DOI。
 * @param title 论文标题。
 * @returns 命中论文 id；未命中返回 null。
 */
export function findDuplicate(handle: DbHandle, doi?: string | null, title?: string | null): string | null {
  const doiKey = normalizeDoi(doi ?? '').toLowerCase()
  if (doiKey) {
    const row = handle.db
      .select({ id: papers.id })
      .from(papers)
      .where(sql`lower(${papers.doi}) = ${doiKey}`)
      .limit(1)
      .get()
    if (row)
      return row.id
  }

  const titleKey = normalizePaperTitle(title)
  if (!titleKey)
    return null
  const rows = handle.db.select({ id: papers.id, title: papers.title, doi: papers.doi }).from(papers).all()
  const candidate = rows.find((row) => {
    if (normalizePaperTitle(row.title) !== titleKey)
      return false
    const candidateDoi = normalizeDoi(row.doi ?? '').toLowerCase()
    return !doiKey || !candidateDoi || candidateDoi === doiKey
  })
  return candidate?.id ?? null
}

/**
 * @description 标题判重键：小写化并折叠连续空白。
 * @param title 原始标题。
 * @returns 规范化标题。
 */
function normalizePaperTitle(title: unknown): string {
  return String(title ?? '').toLocaleLowerCase().replace(/\s+/g, ' ').trim()
}
