/**
 * @description 设置页搜索源面板：源清单（启用开关 / 详情内嵌 API Key）。
 * 启用态存 settings.searchSources（缺省视为启用，首次 = 全部启用）；
 * 可用性由注册表 + settings 凭据推导；启用源只剩一个时锁住该源开关。
 * 行统一规范：行上只放「图标 + 名称」，状态/原因/Key 全部收进展开详情；右侧固定「开关列 + 折叠列」对齐。
 */

import type { SearchSourceDef, SearchSourceEnableMap } from '@renderer/features/search/net/lib/sources'
import { useApp } from '@renderer/app/hooks/useApp'
import { Button } from '@renderer/components/ui/Button'
import { Input } from '@renderer/components/ui/Input'
import SectionCard from '@renderer/components/ui/SectionCard'
import Switch from '@renderer/components/ui/Switch'
import { activeSourceIds, SEARCH_SOURCES, sourceAvailable, sourceEnabled, sourceUnavailableReason } from '@renderer/features/search/net/lib/sources'
import { cn } from '@renderer/lib/cn'
import { saveSetting } from '@renderer/lib/settings'
import { useQueryClient } from '@tanstack/react-query'
import { ChevronDown, Globe } from 'lucide-react'
import { useCallback, useState } from 'react'

export default function SearchSourcesPanel() {
  const { settings } = useApp()
  const qc = useQueryClient()
  const [openIds, setOpenIds] = useState<Record<string, boolean>>({})
  // API Key 编辑草稿（键 = settings 键名；未编辑的键回落显示库中值，失焦清草稿）
  const [keyDrafts, setKeyDrafts] = useState<Record<string, string>>({})

  const saveEnabled = useCallback(
    (id: string, enabled: boolean) => {
      const cur = (settings.searchSources as SearchSourceEnableMap | undefined) ?? {}
      void saveSetting({
        searchSources: {
          ...cur,
          [id]: { ...cur[id], enabled },
        },
      }).then(() => {
        void qc.invalidateQueries({
          queryKey: ['config'],
        })
      })
    },
    [settings, qc],
  )

  /** Key 落库：草稿与库中值一致则跳过；保存后清草稿回到库中值展示 */
  const saveKey = useCallback(
    (def: SearchSourceDef) => {
      const cred = def.credential
      if (!cred)
        return
      const value = (keyDrafts[cred.key] ?? String(settings[cred.key] ?? '')).trim()
      setKeyDrafts((m) => {
        const next = { ...m }
        delete next[cred.key]
        return next
      })
      if (value === String(settings[cred.key] ?? ''))
        return
      void saveSetting({ [cred.key]: value }).then(() => {
        void qc.invalidateQueries({
          queryKey: ['config'],
        })
      })
    },
    [settings, qc, keyDrafts],
  )

  const enabledIds = activeSourceIds(settings)

  return (
    <SectionCard>
      {SEARCH_SOURCES.map((def) => {
        const available = sourceAvailable(def, settings)
        const enabled = sourceEnabled(settings, def.id)
        // 锁定 = 启用源只剩这一个（「全部」模式永远至少留一个可搜的源）
        const locked = available && enabled && enabledIds.length === 1
        const open = !!openIds[def.id]
        const reason = sourceUnavailableReason(def, settings)
        const cred = def.credential ?? null
        // 非必需凭据缺失的降级提示（如 OpenAlex 无 Key 仅首页）
        const credMissingHint
          = cred && !cred.required && cred.hintWhenMissing && String(settings[cred.key] ?? '').trim() === ''
            ? cred.hintWhenMissing
            : null

        // 行上不显示的状态文本，收进展开详情
        const statusText = reason ?? credMissingHint ?? (locked ? '至少保留一个启用源' : null)

        return (
          <div key={def.id} className="py-3">
            <div className="flex items-center gap-2.5">
              {def.icon
                ? (
                    <img
                      src={def.icon}
                      alt=""
                      aria-hidden
                      className={cn('size-4 flex-none', !available && 'opacity-50')}
                    />
                  )
                : (
                    <Globe size={16} className="flex-none text-faint" aria-hidden />
                  )}
              <span className={cn('min-w-0 truncate text-md', available ? 'text-text' : 'text-faint')}>
                {def.label}
              </span>
              {/* 右侧固定列：开关列 w-11（2.75rem）+ 折叠列 w-7（1.75rem），缺项留空以跨行对齐 */}
              <div className="ml-auto flex flex-none items-center">
                <span className="flex w-11 items-center justify-center">
                  {available
                    ? (
                        <Switch
                          checked={enabled}
                          disabled={locked}
                          label={`${def.label} 启用`}
                          onChange={() => saveEnabled(def.id, !enabled)}
                        />
                      )
                    : null}
                </span>
                <span className="flex w-7 items-center justify-center">
                  <Button
                    type="button"
                    aria-expanded={open}
                    aria-label={`${def.label} 详情`}
                    onClick={() => setOpenIds(m => ({ ...m, [def.id]: !m[def.id] }))}
                    variant="ghost"
                    size="icon-sm"
                    className="flex-none"
                  >
                    <ChevronDown
                      className={cn('transition-transform duration-150', open && 'rotate-180')}
                    />
                  </Button>
                </span>
              </div>
            </div>

            {open
              ? (
                  <div className="mt-2 rounded-md bg-panel-soft px-3 pt-2 pb-2.5 text-sm leading-[1.7] text-muted">
                    {statusText
                      ? <div className="text-faint">{statusText}</div>
                      : null}
                    {cred
                      ? (
                          <div>{cred.desc}</div>
                        )
                      : !statusText
                          ? (
                              <div>该来源无需额外配置，默认参与检索。</div>
                            )
                          : null}
                    {cred
                      ? (
                          <Input
                            type="password"
                            className="mt-2"
                            placeholder={cred.placeholder}
                            value={keyDrafts[cred.key] ?? String(settings[cred.key] ?? '')}
                            onChange={e => setKeyDrafts(m => ({ ...m, [cred.key]: e.target.value }))}
                            onBlur={() => saveKey(def)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter')
                                (e.target as HTMLInputElement).blur()
                            }}
                            aria-label={cred.placeholder}
                          />
                        )
                      : null}
                  </div>
                )
              : null}
          </div>
        )
      })}
    </SectionCard>
  )
}
