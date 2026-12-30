/**
 * @description 添加论文页：网页入库 / PDF 入库 / Zotero 迁移三种方式，顶部页签切换。页面底色与内容区
 * 其他页面一致（bg-panel），内容为双栏工作台：左侧录入，右侧预览卡承载摘要与主操作。
 * 全页状态常驻 features/add/store.ts，切视图卸载不丢。
 */

import Tabs from '@renderer/components/ui/Tabs'
import PdfPanel from '@renderer/features/add/components/PdfPanel'
import WebPanel from '@renderer/features/add/components/WebPanel'
import { useAddStore } from '@renderer/features/add/store'
import ZoteroMigrate from '@renderer/features/zotero/components/ZoteroMigrate'
import { cn } from '@renderer/lib/cn'
import { Add as skin } from '@renderer/themes/parts/add'
import { useState } from 'react'

const MODE_TABS: ReadonlyArray<{ id: 'pdf' | 'web' | 'migration', label: string }> = [
  { id: 'pdf', label: 'PDF 入库' },
  { id: 'web', label: '网页入库' },
  { id: 'migration', label: '迁移' },
]

export default function Add() {
  const mode = useAddStore(s => s.mode)
  const [showMigration, setShowMigration] = useState(false)
  /** 入库方式切换（与标题同行，右侧对齐）；迁移视图叠加在 mode 之上 */
  const modeTabs = (
    <Tabs
      items={MODE_TABS}
      value={showMigration ? 'migration' : mode}
      onChange={(id) => {
        if (id === 'migration') {
          setShowMigration(true)
        }
        else {
          setShowMigration(false)
          useAddStore.getState().setMode(id)
        }
      }}
      label="入库方式"
    />
  )
  return (
    <div className={cn('absolute inset-0 overflow-auto', skin.panel)}>
      {/* 标题栏高度遮罩带：页面内容滚上来被它盖住，不进入浮动窗控区域（与列表等页的 h-11 顶条同高） */}
      <div aria-hidden className={cn('sticky top-0 z-20 h-11 flex-none', skin.panel)} />
      <div className={cn('@container flex w-full max-w-280 flex-col', skin.pb6)}>
        <header className={cn('flex items-start justify-between [-webkit-app-region:no-drag]', skin.header)}>
          <div className={cn('flex min-w-0 flex-col', skin.container)}>
            <h1 className={skin.h1}>添加论文</h1>
            <p className={skin.secondary}>抓取元数据或本地提取，确认后入库</p>
          </div>
          {modeTabs}
        </header>

        {showMigration
          ? <ZoteroMigrate />
          : mode === 'pdf'
            ? <PdfPanel />
            : <WebPanel />}
      </div>
    </div>
  )
}
