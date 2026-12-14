/**
 * @description 设置页检索分类：搜索缓存与搜索源启用清单（API Key 内嵌各源详情）。
 */

import { useApp } from '@renderer/app/hooks/useApp'
import { Button } from '@renderer/components/ui/Button'
import { NumberInput } from '@renderer/components/ui/NumberInput'
import SectionCard from '@renderer/components/ui/SectionCard'
import { useLocalSearchStore } from '@renderer/features/search/local/store'
import EasyScholarSettings from '@renderer/features/settings/components/search/EasyScholarSettings'
import SearchSourcesPanel from '@renderer/features/settings/components/search/SearchSources'
import { GroupCaption, SettingRow } from '@renderer/features/settings/ui'
import { logger } from '@renderer/lib/logger'
import { saveSetting } from '@renderer/lib/settings'
import { SEARCH_CACHE_TTL_DEF } from '@shared/lib/settingsMeta'
import { RefreshCw, Trash2 } from 'lucide-react'
import { useEffect, useState } from 'react'
import toast from 'react-hot-toast'

/**
 * @description 检索分类：搜索缓存与搜索源启用清单。
 */
export default function SearchPanel() {
  const { settings } = useApp()
  const indexing = useLocalSearchStore(state => state.progress.indexing)
  const [requesting, setRequesting] = useState(false)
  const rebuildIndex = async () => {
    if (indexing || requesting)
      return
    setRequesting(true)
    try {
      const progress = await window.api.refreshLibrarySearch(true)
      if (progress.error)
        toast.error(progress.error)
      else
        useLocalSearchStore.getState().setProgress(progress)
    }
    catch (error) {
      toast.error(`重建索引失败：${String(error)}`)
    }
    finally {
      setRequesting(false)
    }
  }
  // 搜索缓存 TTL（分钟，0=不缓存；非法/缺省回落 5）
  const configuredCacheTtl = String(
    Number.isFinite(Number(settings.searchCacheTtl))
      ? Number(settings.searchCacheTtl)
      : SEARCH_CACHE_TTL_DEF,
  )
  const [cacheTtlState, setCacheTtlState] = useState(() => ({
    configured: configuredCacheTtl,
    draft: configuredCacheTtl,
  }))
  if (cacheTtlState.configured !== configuredCacheTtl) {
    setCacheTtlState({
      configured: configuredCacheTtl,
      draft: configuredCacheTtl,
    })
  }
  const cacheTtl = cacheTtlState.draft
  // 缓存条数（清理按钮点击后刷新；加载失败显示 0）
  const [cacheCount, setCacheCount] = useState<number | null>(null)

  const refreshCacheCount = () => {
    window.api
      .searchCacheCount()
      .then(setCacheCount)
      .catch(() => setCacheCount(null))
  }
  useEffect(refreshCacheCount, [])

  const saveCacheTtl = async (v: string) => {
    const n = Math.max(0, Math.round(Number(v) || 0))
    const cur = Number(settings.searchCacheTtl)
    if (n === (Number.isFinite(cur)
      ? cur
      : SEARCH_CACHE_TTL_DEF)) {
      return
    }
    await saveSetting({ searchCacheTtl: n })
  }

  const clearCache = async () => {
    try {
      await window.api.searchCacheClear()
    }
    catch (e) {
      logger().error(
        '[search] 清空搜索缓存失败',
        e instanceof Error
          ? e.stack
          : String(e),
      )
      toast.error(`清空搜索缓存失败：${String((e as Error)?.message ?? e)}`)
      return
    }
    refreshCacheCount()
    toast.success('搜索缓存已清空')
  }

  return (
    <>
      <GroupCaption>本地文库</GroupCaption>
      <SectionCard>
        <SettingRow
          label="本地全文索引"
          description="搜索结果缺失时，可重新索引全部论文和附件。重建期间只能搜到已处理的内容。"
          control={(
            <Button variant="ghost" type="button" disabled={indexing || requesting} onClick={() => void rebuildIndex()}>
              <RefreshCw />
              {indexing || requesting
                ? '索引中…'
                : '重建索引'}
            </Button>
          )}
        />
      </SectionCard>
      <GroupCaption>缓存</GroupCaption>
      <SectionCard>
        <SettingRow
          label="搜索缓存"
          description="同一检索在该时长（分钟）内命中缓存直接复用上次结果（搜索页、翻页与 agent 检索共用），应用启动时自动清理过期条目；0 表示不缓存。"
          control={(
            <NumberInput
              fieldClassName="text-right"
              min={0}
              placeholder="5"
              value={cacheTtl}
              onChange={e => setCacheTtlState(current => ({
                ...current,
                draft: e.target.value,
              }))}
              onBlur={e => void saveCacheTtl(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter')
                  (e.target as HTMLInputElement).blur()
              }}
              aria-label="搜索缓存时长（分钟）"
            />
          )}
        />
        <SettingRow
          label="清空搜索缓存"
          description={`已缓存的检索结果页数（当前 ${cacheCount ?? 0} 页）。`}
          control={(
            <Button
              variant="ghost"
              type="button"
              onClick={() => void clearCache()}
            >
              <Trash2 />
              清空缓存
            </Button>
          )}
        />
      </SectionCard>
      <GroupCaption>搜索源</GroupCaption>
      <SearchSourcesPanel />
      <GroupCaption>EasyScholar</GroupCaption>
      <EasyScholarSettings settings={settings} />
    </>
  )
}
