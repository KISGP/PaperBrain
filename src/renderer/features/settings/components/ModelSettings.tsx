import type { TranslateProfile } from '@shared/lib/translateEngines'
import { profilesOf } from '@shared/lib/translateEngines'
import { useQueryClient } from '@tanstack/react-query'
import { ChevronDown, Plus, Trash2 } from 'lucide-react'
import { useState } from 'react'
import toast from 'react-hot-toast'
import { useApp } from '@/app/hooks/useApp'
import { Button } from '@/components/ui/Button'
import SectionCard from '@/components/ui/SectionCard'
import { cn } from '@/lib/cn'
// 设置页「模型」分区：用户模型档案管理（settings.translateProfiles）——OpenAI 兼容端点的具名配置，
// 供整篇/划词/订阅翻译在「翻译」页按场景绑定。
// 行统一规范对齐检索源清单：行上只放「图标 + 名称 + 模型名」与右侧动作列，端点/Key/模型名全收进展开详情；
// 详情字段编辑为本地草稿，失焦整表落库（Enter 同效）。测试连接传该档案当前编辑值。含 Key 明文存设备本地行。
import { saveSetting } from '@/lib/settings'
import { DetailField, GroupCaption } from '../ui'

/**
 * @description 设置页「模型」分区：档案行清单 + 展开详情编辑 + 逐档连接测试。
 */
export default function ModelSettings() {
  const { settings } = useApp()
  const qc = useQueryClient()
  // 本地草稿：新增/编辑/删除先改草稿再落库；未设置过草稿时以设置现值渲染
  const [drafts, setDrafts] = useState<TranslateProfile[] | null>(null)
  const [testingId, setTestingId] = useState<string | null>(null)
  const [openIds, setOpenIds] = useState<Record<string, boolean>>({})
  const profiles = drafts ?? profilesOf(settings.translateProfiles)

  const persist = async (next: TranslateProfile[]) => {
    setDrafts(next)
    await saveSetting({ translateProfiles: next })
    void qc.invalidateQueries({
      queryKey: ['config'],
    })
  }

  const edit = (id: string, patch: Partial<TranslateProfile>) => {
    setDrafts(cur => (cur ?? profilesOf(settings.translateProfiles)).map(p => (p.id === id
      ? {
          ...p,
          ...patch,
        }
      : p)))
  }

  const addProfile = () => {
    const p: TranslateProfile = {
      id: crypto.randomUUID(),
      name: '',
      baseUrl: '',
      key: '',
      model: '',
    }
    setOpenIds(m => ({ ...m, [p.id]: true }))
    void persist([...profiles, p])
  }

  const removeProfile = (id: string) => {
    void persist(profiles.filter(p => p.id !== id))
  }

  const test = async (p: TranslateProfile) => {
    setTestingId(p.id)
    try {
      const res = await window.api.translateTest({ baseUrl: p.baseUrl, key: p.key, model: p.model })
      if (res.ok)
        toast.success(`连接成功（${res.elapsedMs ?? 0}ms）`)
      else toast.error(res.error || '连接失败')
    }
    catch (e) {
      toast.error(String((e as Error)?.message || e))
    }
    finally {
      setTestingId(null)
    }
  }

  return (
    <>
      <GroupCaption
        action={(
          <Button
            variant="ghost"
            type="button"
            className="flex h-7 flex-none cursor-pointer items-center gap-1.5 rounded-md border-0 bg-transparent px-1 text-sm text-muted hover:bg-hover hover:text-text"
            onClick={addProfile}
          >
            <Plus size={13} />
          </Button>
        )}
      >
        模型接入
      </GroupCaption>
      <SectionCard>
        {profiles.length === 0
          ? (
              <div className="py-4 text-base text-faint">
                暂无模型档案。点右上角「添加模型」接入 OpenAI 兼容端点，再在「翻译」页按场景选用。
              </div>
            )
          : (
              profiles.map((p) => {
                const open = !!openIds[p.id]
                return (
                  <div key={p.id} className="py-3">
                    <div className="flex items-center gap-2.5">
                      <span
                        aria-hidden
                        className="flex h-6 w-6 flex-none items-center justify-center rounded-md border border-chipborder bg-chipbg text-xs font-medium text-muted"
                      >
                        {(p.name || p.model || '?').trim().charAt(0).toUpperCase()}
                      </span>
                      <span className="min-w-0 truncate text-md text-text">
                        {p.name.trim() || p.model.trim() || '未命名模型'}
                      </span>
                      <span className="min-w-0 flex-1 truncate text-sm text-faint">{p.model.trim() || '未配置'}</span>
                      <div className="ml-auto flex flex-none items-center">
                        <Button
                          variant="ghost"
                          type="button"
                          disabled={testingId === p.id}
                          onClick={() => void test(p)}
                          className="h-7 flex-none cursor-pointer rounded-md border-0 bg-transparent px-1 text-sm text-muted hover:bg-hover hover:text-text disabled:text-faint"
                        >
                          {testingId === p.id
                            ? '测试中…'
                            : '测试连接'}
                        </Button>
                        <Button
                          variant="ghost"
                          size="icon-xs"
                          type="button"
                          title="删除此模型"
                          aria-label="删除此模型"
                          onClick={() => removeProfile(p.id)}
                        >
                          <Trash2 size={13} />
                        </Button>
                        {/* 右侧固定折叠列（w-7）跨行对齐，对齐检索源清单 */}
                        <span className="flex w-7 items-center justify-center">
                          <Button
                            type="button"
                            aria-expanded={open}
                            aria-label={`${p.name || p.model || '模型'} 详情`}
                            onClick={() => setOpenIds(m => ({ ...m, [p.id]: !m[p.id] }))}
                            variant="ghost"
                            size="icon-sm"
                            className="flex-none"
                          >
                            <ChevronDown
                              size={15}
                              className={cn('transition-transform duration-150', open && 'rotate-180')}
                            />
                          </Button>
                        </span>
                      </div>
                    </div>

                    {open
                      ? (
                          <div className="mt-2 rounded-md bg-panel-soft px-3 pb-2.5 pt-2">
                            <DetailField
                              label="名称"
                              placeholder="下拉显示名（留空用模型名）"
                              value={p.name}
                              onChange={e => edit(p.id, { name: e.target.value })}
                              onBlur={() => void persist(profiles)}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter')
                                  (e.target as HTMLInputElement).blur()
                              }}
                              aria-label="名称"
                            />
                            <DetailField
                              label="API 地址"
                              placeholder="https://api.example.com/v1"
                              value={p.baseUrl}
                              onChange={e => edit(p.id, { baseUrl: e.target.value })}
                              onBlur={() => void persist(profiles)}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter')
                                  (e.target as HTMLInputElement).blur()
                              }}
                              aria-label="API 地址"
                            />
                            <DetailField
                              label="API Key"
                              type="password"
                              placeholder="sk-...（免鉴权端点留空）"
                              value={p.key}
                              onChange={e => edit(p.id, { key: e.target.value })}
                              onBlur={() => void persist(profiles)}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter')
                                  (e.target as HTMLInputElement).blur()
                              }}
                              aria-label="API Key"
                            />
                            <DetailField
                              label="模型名"
                              placeholder="deepseek-chat"
                              value={p.model}
                              onChange={e => edit(p.id, { model: e.target.value })}
                              onBlur={() => void persist(profiles)}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter')
                                  (e.target as HTMLInputElement).blur()
                              }}
                              aria-label="模型名"
                            />
                          </div>
                        )
                      : null}
                  </div>
                )
              })
            )}
      </SectionCard>
    </>
  )
}
