/**
 * @description 源注册表：SearchSourceId → 工厂。以 shared 的源 id 契约为键，新增/改名源时缺项即编译错误。
 * scopus / pubmed / openalex 分别读设置中的 Elsevier / NCBI / OpenAlex API Key（openalex 可选，无 Key 仅首页可翻）
 */

import type { SearchSource } from '@main/domains/search/net/types'
import type { SearchSourceId } from '@shared/search/net/sources'
import { ArxivSource } from '@main/domains/search/net/sources/arxiv'
import { CrossrefSource } from '@main/domains/search/net/sources/crossref'
import { GoogleScholarSource } from '@main/domains/search/net/sources/googleScholar'
import { OpenAlexSource } from '@main/domains/search/net/sources/openalex'
import { PubmedSource } from '@main/domains/search/net/sources/pubmed'
import { ScopusSource } from '@main/domains/search/net/sources/scopus'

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

/**
 * @description 按源 id 构造检索源实例。
 * @param id 源 id（注册表键）。
 * @param elsevierKey Scopus 的 Elsevier API Key。
 * @param pubmedKey PubMed 的 NCBI API Key。
 * @param openalexKey OpenAlex API Key。
 * @returns 源实例；未注册的 id 返回 null。
 */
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
