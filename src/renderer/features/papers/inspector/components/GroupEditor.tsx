import type { Paper, PaperPatch } from '@shared/types'
import { Plus } from 'lucide-react'
// 分组编辑：chips（移除）+ 常驻输入行（聚焦 checklist 浮层点选进出组 / 输入过滤 / 无匹配就地新建并加入）。
// patch 全量提交 groupIds（服务端按 id 数组整体替换）；浮层点击不关闭，支持连续多选。
import { useRef, useState } from 'react'
import toast from 'react-hot-toast'
import { useApp } from '@/app/hooks/useApp'
import { Button } from '@/components/ui/Button'

export default function GroupEditor({
  paper,
  onPatch,
}: {
  paper: Paper
  onPatch: (id: string, patch: PaperPatch) => void
}) {
  const { groups, addGroup } = useApp()
  const [query, setQuery] = useState('')
  const [focused, setFocused] = useState(false)
  const [highlight, setHighlight] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)
  const attached = paper.groupIds ?? []
  const attachedSet = new Set(attached)
  const trimmed = query.trim()
  const lower = trimmed.toLowerCase()
  // 无输入 = 全量候选；有输入 = 名字包含过滤（已挂的组同样列出，行内可再点移出）
  const rows = trimmed
    ? groups.filter(g => g.name.toLowerCase().includes(lower))
    : groups
  // 新建行仅在无同名分组时出现（DB 侧 UNIQUE 索引兜底，此处挡常规重名）
  const showNew = trimmed !== '' && !groups.some(g => g.name.toLowerCase() === lower)
  // 浮层可激活行（新建行置顶）；键盘导航只在可激活行间走
  const menuRows: Array<{ kind: 'new' } | { kind: 'row', id: string }> = [
    ...(showNew
      ? [
          { kind: 'new' as const },
        ]
      : []),
    ...rows.map(g => ({ kind: 'row' as const, id: g.id })),
  ]
  const highlightIndex = menuRows.length === 0
    ? -1
    : Math.min(highlight, menuRows.length - 1)
  // 空字典无输入时仍开浮层给一句引导（此时可激活行为 0）
  const open = focused && (menuRows.length > 0 || groups.length === 0)

  /** 整组勾/取消一个分组：按最新所属数组整体替换提交 */
  const toggle = (groupId: string): void => {
    onPatch(paper.id, {
      groupIds: attachedSet.has(groupId)
        ? attached.filter(id => id !== groupId)
        : [...attached, groupId],
    })
  }

  /** 就地建组并加入：建组失败向上提示；成功后按最新所属数组整体替换提交（字典刷新由 addGroup 的整包失效驱动） */
  const createAndJoin = async (name: string): Promise<void> => {
    try {
      const g = await addGroup(name)
      onPatch(paper.id, {
        groupIds: [...attached, g.id],
      })
      setQuery('')
    }
    catch (e) {
      toast.error(String((e as Error)?.message || e))
    }
  }

  /** 激活浮层第 index 项：新建行走建组并加入，候选行走勾/取消 */
  const activateRow = (index: number): void => {
    const item = menuRows[index]
    if (!item)
      return
    if (item.kind === 'new')
      void createAndJoin(trimmed)
    else toggle(item.id)
  }
  const rowCls = (active: boolean): string =>
    `flex w-full cursor-pointer items-center gap-2 rounded border-0 bg-transparent px-2 py-1.25 text-left text-sm text-text${
      active ? ' bg-hover' : ''}`

  return (
    <div>
      {attached.length > 0
        ? (
            <div className="mb-1.5 flex flex-wrap items-center gap-1.5">
              {groups
                .filter(g => attachedSet.has(g.id))
                .map(g => (
                  <span
                    className="inline-flex items-center gap-1.25 rounded border border-chipborder bg-chipbg py-0.5 pl-2 pr-1 text-xs text-text"
                    key={g.id}
                  >
                    {g.name}
                    <Button
                      variant="destructive"
                      type="button"
                      className="cursor-pointer rounded border-0 bg-transparent px-[0.1875rem] py-0.25 text-xs leading-none text-faint hover:bg-danger-soft hover:text-danger-text"
                      aria-label={`移出分组 ${g.name}`}
                      onClick={() => toggle(g.id)}
                    >
                      ✕
                    </Button>
                  </span>
                ))}
            </div>
          )
        : null}
      <div className="relative">
        <input
          ref={inputRef}
          className="w-full cursor-text rounded-none border-0 border-b border-panel-border bg-transparent px-0 py-1.25 text-sm text-text outline-none transition-colors placeholder:text-faint focus:border-accent-line"
          placeholder="搜索分组，或输入新名称…"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value)
            setHighlight(0)
          }}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown' && highlightIndex >= 0) {
              e.preventDefault()
              setHighlight((highlightIndex + 1) % menuRows.length)
            }
            else if (e.key === 'ArrowUp' && highlightIndex >= 0) {
              e.preventDefault()
              setHighlight((highlightIndex - 1 + menuRows.length) % menuRows.length)
            }
            else if (e.key === 'Enter') {
              e.preventDefault()
              if (highlightIndex >= 0)
                activateRow(highlightIndex)
            }
            else if (e.key === 'Escape') {
              setQuery('')
              inputRef.current?.blur()
            }
          }}
        />
        {open
          ? (
        // mousedown 阻止默认以保住输入框焦点，点击行不闪关浮层
              <div
                className="absolute inset-x-0 top-full z-10 mt-1 max-h-[16rem] overflow-y-auto rounded-md border border-panel-border bg-panel p-1 shadow-pb-float"
                onMouseDown={e => e.preventDefault()}
              >
                {showNew
                  ? (
                      <Button
                        variant="ghost"
                        type="button"
                        className={
                          `flex w-full cursor-pointer items-center gap-1.5 rounded border-0 bg-transparent px-2 py-1.25 text-left text-sm text-accent${
                            highlightIndex === 0
                              ? ' bg-hover'
                              : ''}`
                        }
                        onClick={() => activateRow(0)}
                      >
                        <Plus size={11} className="shrink-0" />
                        <span className="truncate">
                          新建“
                          {trimmed}
                          ”并加入
                        </span>
                      </Button>
                    )
                  : null}
                {groups.length === 0 && !showNew
                  ? (
                      <div className="px-2 py-1.25 text-xs text-faint">
                        输入名称，回车即可新建并加入
                      </div>
                    )
                  : null}
                {rows.map((g) => {
                  const on = attachedSet.has(g.id)
                  const item = menuRows[highlightIndex]
                  const active = !!item && item.kind === 'row' && item.id === g.id
                  return (
                    <Button
                      variant="ghost"
                      key={g.id}
                      type="button"
                      className={rowCls(active)}
                      title={on ? '点击移出分组' : '点击加入分组'}
                      onClick={() => {
                        const idx = menuRows.findIndex(m => m.kind === 'row' && m.id === g.id)
                        if (idx >= 0)
                          activateRow(idx)
                      }}
                    >
                      <span
                        className={
                          `flex h-[0.875rem] w-[0.875rem] shrink-0 items-center justify-center rounded-full border text-2xs leading-none ${
                            on ? 'border-accent bg-accent text-white' : 'border-chipborder text-transparent'}`
                        }
                      >
                        ✓
                      </span>
                      <span className="min-w-0 truncate">{g.name}</span>
                    </Button>
                  )
                })}
              </div>
            )
          : null}
      </div>
    </div>
  )
}
