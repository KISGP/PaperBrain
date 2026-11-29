import type { SearchSourceId } from '@shared/search-net/sources'
// 搜索引擎：SearchSource 接口 + arXiv 域模块 / OpenAlex / Crossref / Scopus / PubMed /
// Scholar 占位。Node 原生 fetch；XML 用轻量正则流解析（零原生依赖）。
import type { SearchSource } from './types'
import { ArxivSource } from './arxiv'
import { CrossrefSource } from './sources/crossref'
import { GoogleScholarSource } from './sources/googleScholar'
import { OpenAlexSource } from './sources/openalex'
import { PubmedSource } from './sources/pubmed'
import { ScopusSource } from './sources/scopus'

export type { SearchItem, SearchPage, SearchSource } from './types'

/* 注册表：以 shared 的源 id 契约为键——新增/改名源时缺项即编译错误，与 renderer 清单不再靠字符串对齐。
   scopus / pubmed / openalex 分别读设置中的 Elsevier / NCBI / OpenAlex API Key（openalex 可选，无 Key 仅首页可翻） */
const SOURCE_FACTORIES: Record<
  SearchSourceId,
  (keys: { elsevier: string | null, pubmed: string | null, openalex: string | null }) => SearchSource
> = {
  arxiv: () => new ArxivSource(),
  openalex: k => new OpenAlexSource(k.openalex),
  crossref: () => new CrossrefSource(),
  scopus: k => new ScopusSource(k.elsevier),
  pubmed: k => new PubmedSource(k.pubmed),
  google_scholar: () => new GoogleScholarSource(),
}

export function findSource(
  id: string,
  elsevierKey?: string | null,
  pubmedKey?: string | null,
  openalexKey?: string | null,
): SearchSource | null {
  const factory = SOURCE_FACTORIES[id as SearchSourceId]
  return factory
    ? factory({ elsevier: elsevierKey ?? null, pubmed: pubmedKey ?? null, openalex: openalexKey ?? null })
    : null
}
