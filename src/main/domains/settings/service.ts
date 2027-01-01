/**
 * @description 设置域：账号偏好行（server key=account）与设备偏好行（local key=app）双行 JSON。
 * 键按 ACCOUNT_SETTING_KEYS 归属：账号偏好随 server.sqlite 同步，设备偏好（API Key/代理/引擎路径/并发等）永不离开本机。
 */

import { type Core } from '@main/infra/core'
import { type DbHandle, type Json } from '@main/infra/db/client'
import { settings } from '@main/infra/db/drizzle'
import { isRecord } from '@main/infra/records'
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
import { DEFAULT_READING_RANGE, readingRangeOf } from '@shared/lib/reading'
import {
  DEFAULT_INSPECTOR_AUTO_OPEN,
  DETECT_CONCURRENCY,
  EXTRACT_CONCURRENCY,
  INSPECTOR_MODE,
  isUiStyle,
  LATEX_OVERLEAF_AUTO_SYNC_MINUTES_DEFAULT,
  LATEX_PREVIEW_RETENTION_DEFAULT,
  normalizeInspectorMode,
  normalizeRailWidth,
  normalizeSidebarRecentLimit,
  normalizeThemeTransition,
  normalizeUiFontSize,
  normalizeUiMotion,
  normalizeWordbookLayout,
  SEARCH_CACHE_TTL_DEF,
  SIDEBAR_RECENT_LIMIT,
  THEME_TRANSITION,
  TRANSLATE_CACHE_TTL_DEF,
  TRANSLATE_CONCURRENCY,
  UI_STYLE,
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
  'themeTransition',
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
 * @description 按偏好字段确定读写所在行。
 */
function settingRowKey(field: string): string {
  return (ACCOUNT_SETTING_KEYS as readonly string[]).includes(field)
    ? ACCOUNT_ROW_KEY
    : DEVICE_ROW_KEY
}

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
    inspectorMode: INSPECTOR_MODE.def,
    inspectorAutoOpen: DEFAULT_INSPECTOR_AUTO_OPEN,
    readingRangeDays: DEFAULT_READING_RANGE,
    uiStyle: UI_STYLE.def,
    themeTransition: THEME_TRANSITION.def,
    gridCover3d: false,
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
  Object.assign(merged, readSettingsRow(core.handle, ACCOUNT_ROW_KEY), readSettingsRow(core.localHandle, DEVICE_ROW_KEY))
  if (!isAgentSystemPrompt(merged.agentSystemPrompt))
    settingsLog.warn('Agent 系统提示词无效，已回退到默认值。')
  merged.agentSystemPrompt = agentSystemPromptOf(merged.agentSystemPrompt)
  merged.railWidth = normalizeRailWidth(merged.railWidth)
  if (readingRangeOf(merged.readingRangeDays) !== merged.readingRangeDays) {
    settingsLog.warn('阅读记录范围无效，已回退到默认值。')
    merged.readingRangeDays = DEFAULT_READING_RANGE
  }
  const sidebarRecentLimit = normalizeSidebarRecentLimit(merged.sidebarRecentLimit)
  if (sidebarRecentLimit !== merged.sidebarRecentLimit)
    settingsLog.warn('侧栏最近访问条数无效，已回退到默认值或合法范围。')
  merged.sidebarRecentLimit = sidebarRecentLimit
  merged.uiFontSize = normalizeUiFontSize(merged.uiFontSize)
  merged.uiMotion = normalizeUiMotion(merged.uiMotion)
  if (normalizeThemeTransition(merged.themeTransition) !== merged.themeTransition) {
    settingsLog.warn('主题切换效果无效，已回退为关闭。')
    merged.themeTransition = THEME_TRANSITION.def
  }
  if (!isUiStyle(merged.uiStyle)) {
    settingsLog.warn('应用主题无效，已回退到经典风格。')
    merged.uiStyle = UI_STYLE.def
  }
  if (typeof merged.gridCover3d !== 'boolean') {
    settingsLog.warn('论文网格 3D 效果设置无效，已回退为关闭。')
    merged.gridCover3d = false
  }
  if (normalizeInspectorMode(merged.inspectorMode) !== merged.inspectorMode) {
    settingsLog.warn('论文详情栏显示方式无效，已回退为浮窗。')
    merged.inspectorMode = INSPECTOR_MODE.def
  }
  if (typeof merged.inspectorAutoOpen !== 'boolean') {
    settingsLog.warn('点击论文时自动展开详情栏的设置无效，已恢复默认值。')
    merged.inspectorAutoOpen = DEFAULT_INSPECTOR_AUTO_OPEN
  }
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
 * @returns 供即时生效逻辑使用的已规范化变更。
 */
export function saveSettings(core: Core, patch: Json): Json {
  const accountPatch: Json = {}
  const devicePatch: Json = {}
  for (const [k, v] of Object.entries(patch)) {
    if (k === '__proto__')
      throw new TypeError('设置字段无效。')
    if (settingRowKey(k) === ACCOUNT_ROW_KEY)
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
  if (Object.hasOwn(devicePatch, 'readingRangeDays') && readingRangeOf(devicePatch.readingRangeDays) !== devicePatch.readingRangeDays)
    throw new TypeError('阅读记录范围无效。')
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
  if (Object.hasOwn(accountPatch, 'themeTransition') && normalizeThemeTransition(accountPatch.themeTransition) !== accountPatch.themeTransition)
    throw new TypeError('主题切换效果无效。')
  if (Object.hasOwn(devicePatch, 'uiStyle') && !isUiStyle(devicePatch.uiStyle))
    throw new TypeError('应用主题无效。')
  if (Object.hasOwn(devicePatch, 'gridCover3d') && typeof devicePatch.gridCover3d !== 'boolean')
    throw new TypeError('论文网格 3D 效果设置无效。')
  if (Object.hasOwn(devicePatch, 'inspectorMode') && normalizeInspectorMode(devicePatch.inspectorMode) !== devicePatch.inspectorMode)
    throw new TypeError('论文详情栏显示方式无效。')
  if (Object.hasOwn(devicePatch, 'inspectorAutoOpen') && typeof devicePatch.inspectorAutoOpen !== 'boolean')
    throw new TypeError('点击论文时自动展开详情栏的设置无效。')
  if (Object.hasOwn(devicePatch, 'wordbookLayout'))
    devicePatch.wordbookLayout = normalizeWordbookLayout(devicePatch.wordbookLayout)
  if (Object.hasOwn(devicePatch, 'onnxInferenceDevice'))
    devicePatch.onnxInferenceDevice = normalizeOnnxInferenceDevice(devicePatch.onnxInferenceDevice)
  if (Object.hasOwn(devicePatch, 'onnxGpuDeviceId'))
    devicePatch.onnxGpuDeviceId = normalizeOnnxGpuDeviceId(devicePatch.onnxGpuDeviceId)
  if (Object.hasOwn(devicePatch, 'mdImagePasteMode'))
    devicePatch.mdImagePasteMode = normalizeMdImagePasteMode(devicePatch.mdImagePasteMode)
  if (Object.hasOwn(devicePatch, 'latexShortcuts'))
    devicePatch.latexShortcuts = normalizeLatexShortcutDiff(devicePatch.latexShortcuts)
  writeSettingsRow(core.handle, ACCOUNT_ROW_KEY, accountPatch)
  writeSettingsRow(core.localHandle, DEVICE_ROW_KEY, devicePatch)
  return {
    ...accountPatch,
    ...devicePatch,
  }
}

/**
 * @description 读取偏好设置，仅保留归属当前库的字段，避免同步数据覆盖设备配置。
 * @param handle 设置所在库。
 * @param key 偏好行键。
 * @returns 校验后的偏好，缺失或损坏时返回空对象。
 */
function readSettingsRow(handle: DbHandle, key: string): Json {
  const row = handle.db.select({ value: settings.value }).from(settings).where(eq(settings.key, key)).get()
  if (!row)
    return {}
  let value: unknown
  try {
    value = JSON.parse(row.value ?? '')
  }
  catch {
    settingsLog.warn('设置行解析失败，已忽略该行。', key)
    return {}
  }
  if (!isRecord(value)) {
    settingsLog.warn('设置行不是对象，已忽略该行。', key)
    return {}
  }
  for (const field of Object.keys(value)) {
    if (field === '__proto__' || settingRowKey(field) !== key) {
      delete value[field]
      settingsLog.warn('设置字段归属无效，已忽略。', key, field)
    }
  }
  return value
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
  const current = readSettingsRow(handle, key)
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
