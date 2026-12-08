/**
 * @description EasyScholar 官方指标及设置页说明、标签分组名。
 * @remarks 键顺序即设置页的勾选顺序：国际指标、中科院分区、收录与评价目录、高校期刊目录。
 */
export const EASY_SCHOLAR_METRICS = {
  sci: { label: 'JCR', description: 'SCI分区-JCR' },
  ssci: { label: 'JCR SSCI', description: 'SSCI分区-JCR' },
  ahci: { label: 'A&HCI' },
  sciif: { label: '影响因子', description: 'SCI影响因子-JCR' },
  sciif5: { label: 'SCI五年影响因子-JCR' },
  jci: { label: 'JCI指数-JCR' },
  eii: { label: 'EI检索' },

  sciUp: { label: '中科院', description: 'SCI升级版分区-中科院' },
  sciUpTop: { label: '中科院 Top', description: '中科院升级版Top分区' },
  sciUpSmall: { label: '中科院升级版小类分区' },
  sciBase: { label: 'SCI基础版分区-中科院' },
  sciwarn: { label: '中科院预警' },

  ccf: { label: 'CCF', description: '中国计算机学会' },
  fms: { label: 'FMS' },
  ajg: { label: 'ABS学术期刊指南' },
  utd24: { label: 'UTD24' },
  ft50: { label: 'FT50' },
  esi: { label: 'ESI学科分类' },
  cssci: { label: '南大核心' },
  cscd: { label: '中国科学引文数据库' },
  pku: { label: '北大核心' },
  zhongguokejihexin: { label: '中国科技核心期刊' },
  xr: { label: '新锐学术' },
  xrTop: { label: '新锐学术Top分区' },
  xrSmall: { label: '新锐学术小类分区' },
  xrWarn: { label: '新锐学术预警' },

  cju: { label: '长江大学', description: '长江大学' },
  cpu: { label: '中国药科大学' },
  cqu: { label: '重庆大学' },
  cug: { label: '中国地质大学' },
  cufe: { label: '中央财经大学' },
  fdu: { label: '复旦大学' },
  hhu: { label: '河海大学' },
  nju: { label: '南京大学' },
  ruc: { label: '中国人民大学' },
  scu: { label: '四川大学' },
  sdufe: { label: '山东财经大学' },
  sjtu: { label: '上海交通大学' },
  swjtu: { label: '西南交通大学' },
  swufe: { label: '西南财经大学' },
  uibe: { label: '对外经济贸易大学' },
  xdu: { label: '西安电子科技大学' },
  xju: { label: '新疆大学' },
  xmu: { label: '厦门大学' },
  zju: { label: '浙江大学' },
} as const

/**
 * @description PaperBrain 使用的 EasyScholar 指标标识。
 */
export type EasyScholarMetric = keyof typeof EASY_SCHOLAR_METRICS

/**
 * @description 初次启用时默认生成标签的 EasyScholar 指标。
 */
export const EASY_SCHOLAR_DEFAULT_METRICS = [
  'sci',
  'ssci',
  'sciUp',
  'sciUpTop',
  'sciif',
  'ccf',
] as const satisfies readonly EasyScholarMetric[]

/**
 * @description 归一化已选指标清单：丢弃未知项并去重，值整体无效时回退默认指标。
 * @param value 设置中读取的原始值。
 * @returns 去重后的有效指标；空数组表示未选任何指标。
 * @remarks 空数组合法，只有非数组或全是未知项时才回退默认指标。
 */
export function normalizeEasyScholarMetrics(value: unknown): EasyScholarMetric[] {
  if (!Array.isArray(value))
    return [...EASY_SCHOLAR_DEFAULT_METRICS]
  const metrics = [
    ...new Set(value.filter((metric): metric is EasyScholarMetric =>
      typeof metric === 'string' && Object.hasOwn(EASY_SCHOLAR_METRICS, metric))),
  ]
  return metrics.length || value.length === 0
    ? metrics
    : [...EASY_SCHOLAR_DEFAULT_METRICS]
}

/**
 * @description 不对应具体期刊或会议的出处占位名（小写），这类出处不查询期刊等级。
 */
export const PLACEHOLDER_VENUE_NAMES: readonly string[] = ['arxiv']

/**
 * @description 判断出处是否为占位名，比较时忽略首尾空白与大小写。
 * @param name 出处名称。
 * @returns 是占位名时为 true。
 */
export function isPlaceholderVenue(name: string): boolean {
  const normalized = name.trim().toLowerCase()
  return PLACEHOLDER_VENUE_NAMES.includes(normalized)
}

/**
 * @description 本机 EasyScholar 配置和最近一批查询的状态。
 */
export interface EasyScholarStatus {
  /** 本机密钥可用。 */
  configured: boolean
  /** 等待或正在查询的出处数。 */
  pending: number
  /** 最近一批成功查询的出处数。 */
  succeeded: number
  /** 最近一批查询失败的出处数。 */
  failed: number
  /** 最近一次查询失败的安全提示。 */
  error?: string
}

/**
 * @description 文库中单个出处的 EasyScholar 快照与本机查询状态。
 */
export interface EasyScholarVenueStatus {
  /** 本机可以发起查询。 */
  configured: boolean
  /** 出处处于等待或查询中。 */
  pending: boolean
  /** 最近一次成功查询的时间。 */
  checkedAt?: string
  /** 最近一次查询失败的安全提示。 */
  error?: string
  /** 最近一次成功返回的指标名称与原值。 */
  metrics: Array<{ label: string, value: string }>
  /** 出处当前有效的标签 ID，合并用户与 EasyScholar 关联。 */
  tagIds: string[]
  /** 出处由用户直接绑定的标签 ID。 */
  manualTagIds: string[]
}

/**
 * @description 用户新增或移除出处标签关联。
 */
export type VenueTagChange = { action: 'add', path: string } | { action: 'remove', tagId: string }
