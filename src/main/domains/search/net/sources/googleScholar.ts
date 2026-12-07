/**
 * @description Google 学术（占位，需 SerpApi Key）
 */

import type { SearchPage, SearchSource } from '@main/domains/search/net/types'
import type { SearchSourceCapabilities } from '@shared/search/net/capabilities'
import { SEARCH_CAPABILITIES } from '@shared/search/net/capabilities'

export class GoogleScholarSource implements SearchSource {
  readonly capabilities: SearchSourceCapabilities = SEARCH_CAPABILITIES.google_scholar

  id(): string {
    return 'google_scholar'
  }

  /**
   * @description 恒不可用（需 SerpApi Key，未接入；抛错由路由层转提示）。
   */
  search(): Promise<SearchPage> {
    return Promise.reject(new Error('Google 学术：需配置 SerpApi Key，暂不可用'))
  }
}
