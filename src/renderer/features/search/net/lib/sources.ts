import type { SearchSourceId } from '@shared/search/net/sources'
// 搜索源注册表：id / 显示名 / 图标 / 徽标配色 / 凭据要求的单一事实源。
// 设置页源开关清单与搜索页源下拉、结果徽标、错误提示共同消费；
// main 域 findSource 以 shared 源 id 契约为键的 Record 注册表，id 契约编译期对齐。
import type { Settings } from '@shared/types'
import { SEARCH_API_KEY_SETTINGS } from '@shared/search/net/keys'

/**
 * @description 源凭据要求（API Key 以自由键形式存 settings）。
 */
export interface SearchSourceCredential {
  /** settings 中的键名 */
  key: string
  /** 是否必需：true = 缺失时源不可用（清单行无开关）；false = 缺失时降级可用 */
  required: boolean
  /** 详情区输入框占位文案 */
  placeholder: string
  /** 详情区说明文案 */
  desc: string
  /** 非必需凭据缺失时的行内提示（required=true 走不可用态文本，不需要此项） */
  hintWhenMissing?: string
}

/**
 * @description 搜索源注册条目。
 */
export interface SearchSourceDef {
  /** 源 id（shared 源 id 契约的成员；main 域 findSource、search_papers 的 source 参数同源） */
  id: SearchSourceId
  /** 显示名（下拉、清单、徽标、错误提示共用） */
  label: string
  /** 图标（assets 下图片路径）；无图源为 null，消费方自备兜底图标 */
  icon: string | null
  /** 聚合模式结果徽标的配色类 */
  badgeCls: string
  /** 凭据要求；缺省 = 无凭据即可用 */
  credential?: SearchSourceCredential
  /** 占位源：后端尚未实现，任何设置下都不可用 */
  placeholder?: boolean
}

// 源注册表：键穷尽 shared 源 id 契约（缺项/多写/条目 id 与键不一致均编译错误），键序即注册表顺序。
const SOURCE_DEFS: { [K in SearchSourceId]: SearchSourceDef & { id: K } } = {
  arxiv: {
    id: 'arxiv',
    label: 'arXiv',
    icon: 'assets/arxiv.png',
    badgeCls: 'text-[#b3261e] bg-[#fbe9e7]',
  },
  openalex: {
    id: 'openalex',
    label: 'OpenAlex',
    icon: 'assets/openalex.png',
    badgeCls: 'text-[#1f6fb2] bg-[#e7f1fb]',
    credential: {
      key: SEARCH_API_KEY_SETTINGS.openalex,
      required: false,
      placeholder: 'OpenAlex API Key',
      desc: '2026-02 起官方要求 API Key：不填仅能取首页结果且每日额度受限；在 openalex.org 免费注册后填入可恢复完整翻页。',
      hintWhenMissing: '未配 Key：仅首页结果',
    },
  },
  pubmed: {
    id: 'pubmed',
    label: 'PubMed',
    icon: 'assets/pubmed.png',
    badgeCls: 'text-[#20558a] bg-[#e7f0f8]',
    credential: {
      key: SEARCH_API_KEY_SETTINGS.pubmed,
      required: false,
      placeholder: 'NCBI API Key（可选）',
      desc: '不填 Key 也可用（3 次/秒）。在 ncbi.nlm.nih.gov/account 免费申请 API Key 填入可提升至 10 次/秒。',
    },
  },
  scopus: {
    id: 'scopus',
    label: 'Elsevier',
    icon: 'assets/elsevier.png',
    badgeCls: 'text-[#9a5b00] bg-[#fbf0dd]',
    credential: {
      key: SEARCH_API_KEY_SETTINGS.elsevier,
      required: true,
      placeholder: 'Elsevier API Key',
      desc: '在 dev.elsevier.com 免费申请 API Key 后填入即可启用：元数据 + 被引数 + 卷期页，摘要与全文属机构订阅。',
    },
  },
  crossref: {
    id: 'crossref',
    label: 'Crossref',
    icon: 'assets/Crossref.png',
    badgeCls: 'text-[#3a6a3a] bg-[#e9f3e9]',
  },
  google_scholar: {
    id: 'google_scholar',
    label: 'Google 学术',
    icon: null,
    badgeCls: '',
    placeholder: true,
  },
}

/**
 * @description 注册表顺序即聚合去重顺序与各处清单展示顺序。
 */
export const SEARCH_SOURCES = Object.values(SOURCE_DEFS)

/**
 * @description 源 id → 显示名（徽标、错误提示、降级说明共用派生表）。
 */
export const SOURCE_LABEL: Record<string, string> = Object.fromEntries(
  SEARCH_SOURCES.map(d => [d.id, d.label]),
)

/**
 * @description 源 id → 聚合结果徽标配色类。
 */
export const SOURCE_BADGE_CLS: Record<string, string> = Object.fromEntries(
  SEARCH_SOURCES.map(d => [d.id, d.badgeCls]),
)

/**
 * @description 源启用态落库形态（settings.searchSources 自由键值段；缺省条目视为启用）。
 */
export type SearchSourceEnableMap = Record<string, { enabled?: boolean }>

/**
 * 读源启用态。
 * @description 缺省条目视为启用（首次使用 = 全部启用，聚合默认覆盖全部搜索源）。
 * @param settings 应用设置（自由键值）。
 * @param id 源 id。
 * @returns 是否启用。
 */
export function sourceEnabled(settings: Settings, id: string): boolean {
  const map = settings.searchSources as SearchSourceEnableMap | undefined
  return map?.[id]?.enabled !== false
}

/**
 * 判定源在当前设置下是否可用。
 * @description 占位源不可用；凭据必需且未填时不可用（凭据可选的源缺失也能用）。
 * @param def 源注册条目。
 * @param settings 应用设置（自由键值）。
 * @returns 是否可用。
 */
export function sourceAvailable(def: SearchSourceDef, settings: Settings): boolean {
  if (def.placeholder)
    return false
  const cred = def.credential
  if (cred?.required) {
    const v = settings[cred.key]
    return typeof v === 'string' && v.trim() !== ''
  }
  return true
}

/**
 * @description 不可用原因短句（供清单行状态文本）。
 * @param def 源注册条目。
 * @param settings 应用设置（自由键值）。
 * @returns 原因短句；源可用返回 null。
 */
export function sourceUnavailableReason(def: SearchSourceDef, settings: Settings): string | null {
  if (def.placeholder)
    return '暂不可用'
  if (def.credential?.required) {
    const v = settings[def.credential.key]
    if (!(typeof v === 'string' && v.trim() !== ''))
      return '需 API Key'
  }
  return null
}

/**
 * 当前实际参与检索的源 id 列表。
 * @description 注册表顺序 × 可用 × 启用；聚合「全部」模式与设置页锁定判定共用。
 * @param settings 应用设置（自由键值）。
 * @returns 启用且可用的源 id 列表（保持注册表顺序）。
 */
export function activeSourceIds(settings: Settings): string[] {
  return SEARCH_SOURCES.filter(d => sourceAvailable(d, settings) && sourceEnabled(settings, d.id)).map(
    d => d.id,
  )
}
