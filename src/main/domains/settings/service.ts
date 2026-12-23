/**
 * @description 设置域：账号偏好行（server key=account）与设备偏好行（local key=app）双行 JSON。
 * 键按 ACCOUNT_SETTING_KEYS 归属：账号偏好随 server.sqlite 同步，设备偏好（API Key/代理/引擎路径/并发等）永不离开本机。
 */

import { type Core } from '@main/infra/core'
import { type DbHandle, type Json } from '@main/infra/db/client'
import { settings } from '@main/infra/db/drizzle'
import { agentSystemPromptOf, DEFAULT_AGENT_SYSTEM_PROMPT, isAgentSystemPrompt } from '@shared/agent/systemPrompt'
import { EASY_SCHOLAR_DEFAULT_METRICS } from '@shared/easyScholar'
import {
  normalizeOnnxGpuDeviceId,
  normalizeOnnxInferenceDevice,
} from '@shared/lib/inferenceDevice'
import { normalizeLatexShortcutDiff } from '@shared/lib/latexShortcuts'
import {
  DEFAULT_MD_IMAGE_PASTE_MODE,
  normalizeMdImagePasteMode,
} from '@shared/lib/markdownImages'
import {
  DETECT_CONCURRENCY,
  EXTRACT_CONCURRENCY,
  LATEX_OVERLEAF_AUTO_SYNC_MINUTES_DEFAULT,
  LATEX_PREVIEW_RETENTION_DEFAULT,
  normalizeRailWidth,
  normalizeSidebarRecentLimit,
  normalizeUiFontSize,
  normalizeUiMotion,
  normalizeWordbookLayout,
  SEARCH_CACHE_TTL_DEF,
  SIDEBAR_RECENT_LIMIT,
  TRANSLATE_CACHE_TTL_DEF,
  TRANSLATE_CONCURRENCY,
  WORDBOOK_LAYOUT,
} from '@shared/lib/settingsMeta'
import { SEARCH_API_KEY_SETTINGS } from '@shared/search/net/keys'
import { eq } from 'drizzle-orm'
import log from 'electron-log/main'

const settingsLog = log.scope('settings')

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
  'easyScholarMetrics',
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
    agentSystemPrompt: DEFAULT_AGENT_SYSTEM_PROMPT,
    [SEARCH_API_KEY_SETTINGS.elsevier]: '',
    [SEARCH_API_KEY_SETTINGS.pubmed]: '',
    [SEARCH_API_KEY_SETTINGS.openalex]: '',
    autoDownloadPdf: false,
    minimizeToTrayOnClose: false,
    showSyncButton: false,
    zoteroConnectorEnabled: true,
    attachmentDeleteWarn: true,
    // 论文列表布局：表格、卡片、网格。
    listLayout: 'table',
    wordbookLayout: WORDBOOK_LAYOUT.def,
    // 论文列表允许同时展开多篇附件。
    listMultiExpand: true,
    // 侧边栏最近访问条数上限。
    sidebarRecentLimit: SIDEBAR_RECENT_LIMIT.def,
    // 圆角面板：内容面板内缩成圆角卡片（默认关闭）
    roundedPanels: false,
    searchCacheTtl: SEARCH_CACHE_TTL_DEF,
    easyScholarMetrics: [...EASY_SCHOLAR_DEFAULT_METRICS],
    uiFont: '',
    // 从 Google Fonts 添加的字体家族名清单（css2 直链，选中态 uiFont 存 online:<Family>）
    onlineFonts: [],
    annotationColors: [],
    createAnnotationCardByDefault: true,
    mdShortcuts: {},
    latexShortcuts: {},
    mdImagePasteMode: DEFAULT_MD_IMAGE_PASTE_MODE,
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
    // 翻译并发闸：全局 LLM 请求同时上限（跨论文共享）
    translateConcurrency: TRANSLATE_CONCURRENCY.def,
    // 翻译缓存有效期（分钟，0=永不过期；读取侧过期不命中，应用启动时物理清扫）
    translateCacheTtl: TRANSLATE_CACHE_TTL_DEF,
    latexEngineDir: '',
    latexCacheDir: '',
    latexPreviewRetentionDays: LATEX_PREVIEW_RETENTION_DEFAULT,
    // LaTeX 主编译文件：开启时所有编译以该文件为入口（按工作区根解析，可为子目录路径，不做存在性校验）；
    // 关闭或值为空时编译当前聚焦的 .tex 文件
    latexMainEntryEnabled: true,
    latexMainEntryFile: 'main.tex',
    // Overleaf 自动同步：打开的 LaTeX 工作区按设定间隔自动双向同步（删除与冲突仍弹窗确认）
    latexOverleafAutoSync: true,
    latexOverleafAutoSyncMinutes: LATEX_OVERLEAF_AUTO_SYNC_MINUTES_DEFAULT,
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
  if (!isAgentSystemPrompt(merged.agentSystemPrompt))
    settingsLog.warn('Agent 系统提示词无效，已回退到默认值。')
  merged.agentSystemPrompt = agentSystemPromptOf(merged.agentSystemPrompt)
  merged.railWidth = normalizeRailWidth(merged.railWidth)
  const sidebarRecentLimit = normalizeSidebarRecentLimit(merged.sidebarRecentLimit)
  if (sidebarRecentLimit !== merged.sidebarRecentLimit)
    settingsLog.warn('侧栏最近访问条数无效，已回退到默认值或合法范围。')
  merged.sidebarRecentLimit = sidebarRecentLimit
  merged.uiFontSize = normalizeUiFontSize(merged.uiFontSize)
  merged.uiMotion = normalizeUiMotion(merged.uiMotion)
  const wordbookLayout = normalizeWordbookLayout(merged.wordbookLayout)
  if (wordbookLayout !== merged.wordbookLayout) {
    settingsLog.warn('词句收藏布局无效，已回退为单列。')
    merged.wordbookLayout = wordbookLayout
  }
  merged.onnxInferenceDevice = normalizeOnnxInferenceDevice(merged.onnxInferenceDevice)
  merged.onnxGpuDeviceId = normalizeOnnxGpuDeviceId(merged.onnxGpuDeviceId)
  merged.mdImagePasteMode = normalizeMdImagePasteMode(merged.mdImagePasteMode)
  const latexShortcuts = normalizeLatexShortcutDiff(merged.latexShortcuts)
  const rawShortcuts = merged.latexShortcuts
  if (!rawShortcuts || typeof rawShortcuts !== 'object' || Array.isArray(rawShortcuts)
    || Object.keys(rawShortcuts).length !== Object.keys(latexShortcuts).length) {
    settingsLog.warn('LaTeX 快捷键设置无效，已忽略无法识别的绑定。')
  }
  merged.latexShortcuts = latexShortcuts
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
  if (Object.hasOwn(devicePatch, 'agentSystemPrompt')) {
    if (!isAgentSystemPrompt(devicePatch.agentSystemPrompt))
      throw new Error('Agent 系统提示词不能为空。')
    devicePatch.agentSystemPrompt = agentSystemPromptOf(devicePatch.agentSystemPrompt)
  }
  if (Object.hasOwn(devicePatch, 'railWidth'))
    devicePatch.railWidth = normalizeRailWidth(devicePatch.railWidth)
  if (Object.hasOwn(devicePatch, 'sidebarRecentLimit')) {
    const sidebarRecentLimit = normalizeSidebarRecentLimit(devicePatch.sidebarRecentLimit)
    if (sidebarRecentLimit !== devicePatch.sidebarRecentLimit)
      settingsLog.warn('收到无效的侧栏最近访问条数，已回退到默认值或合法范围。')
    devicePatch.sidebarRecentLimit = sidebarRecentLimit
  }
  if (Object.hasOwn(devicePatch, 'uiFontSize'))
    devicePatch.uiFontSize = normalizeUiFontSize(devicePatch.uiFontSize)
  if (Object.hasOwn(devicePatch, 'uiMotion'))
    devicePatch.uiMotion = normalizeUiMotion(devicePatch.uiMotion)
  if (Object.hasOwn(devicePatch, 'wordbookLayout'))
    devicePatch.wordbookLayout = normalizeWordbookLayout(devicePatch.wordbookLayout)
  if (Object.hasOwn(devicePatch, 'latexShortcuts'))
    devicePatch.latexShortcuts = normalizeLatexShortcutDiff(devicePatch.latexShortcuts)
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
