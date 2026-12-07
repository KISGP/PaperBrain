import type { SearchTab } from '@renderer/store/store'
import type { ReactNode } from 'react'
import Tabs from '@renderer/components/ui/Tabs'
import LocalSearch from '@renderer/features/search/local/components/LocalSearch'
import NetSearch from '@renderer/features/search/net/components/NetSearch'
import { useUiStore } from '@renderer/store/store'

const TABS: ReadonlyArray<{ id: SearchTab, label: string }> = [
  { id: 'local', label: '本地文库' },
  { id: 'net', label: '网络检索' },
]

export default function SearchPage() {
  const activeTab = useUiStore(state => state.searchTab)
  const setTab = useUiStore(state => state.setSearchTab)

  const tabs: ReactNode = (
    <div className="flex justify-center [-webkit-app-region:no-drag]">
      <Tabs items={TABS} value={activeTab} onChange={setTab} label="检索方式" />
    </div>
  )

  return activeTab === 'local'
    ? (
        <div id="search-panel-local" role="tabpanel" className="absolute inset-0">
          <LocalSearch tabs={tabs} />
        </div>
      )
    : (
        <div id="search-panel-net" role="tabpanel" className="absolute inset-0">
          <NetSearch tabs={tabs} />
        </div>
      )
}
