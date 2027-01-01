/**
 * @description 分组编辑：chips（移除）+ 墙尾「+ 新建分组」chip 点击原地展开胶囊输入（聚焦 checklist 浮层点选
 * 进出组 / 输入过滤 / 无匹配就地新建并加入），失焦或 Esc 收起回 chip；浮层点击不关闭，支持连续多选。
 * patch 全量提交 groupIds（服务端按 id 数组整体替换）。
 */

import { useApp } from '@renderer/app/hooks/useApp'
import { Button } from '@renderer/components/ui/Button'
import { Chip } from '@renderer/components/ui/Chip'
import { Input } from '@renderer/components/ui/Input'
import ScrollPane from '@renderer/components/ui/ScrollPane'
import { cn } from '@renderer/lib/cn'
import { GroupEditor as skin } from '@renderer/themes/parts/papers'
import Surface from '@renderer/themes/Surface'
import { type Paper, type PaperPatch } from '@shared/types'
import { Plus, X } from 'lucide-react'
import { useRef, useState } from 'react'
import toast from 'react-hot-toast'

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
  const [creating, setCreating] = useState(false)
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
    cn('h-auto w-full justify-start text-left', skin.rowCls, active && skin.rowCls2)
  /** 收起胶囊输入回 chip：清过滤词与高亮（勾选/建组成功后不收，支持连续多选） */
  const collapse = (): void => {
    setCreating(false)
    setFocused(false)
    setQuery('')
    setHighlight(0)
  }

  return (
    <div className="relative">
      <div className={cn('flex flex-wrap items-center', skin.container)}>
        {groups
          .filter(g => attachedSet.has(g.id))
          .map(g => (
            <span
              className={cn('inline-flex items-center', skin.spanBorderChipborder)}
              key={g.id}
            >
              {g.name}
              <Button
                type="button"
                variant="ghost"
                size="icon-2xs"
                className={skin.action}
                aria-label={`移出分组 ${g.name}`}
                onClick={() => toggle(g.id)}
              >
                <X />
              </Button>
            </span>
          ))}
        {creating
          ? (
              <Input
                ref={inputRef}
                size="inline"
                autoFocus
                className={cn('h-pane-label w-40', skin.Input)}
                placeholder="搜索分组，或输入新名称…"
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value)
                  setHighlight(0)
                }}
                onFocus={() => setFocused(true)}
                onBlur={collapse}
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
            )
          : (
              <Chip className={skin.Chip} onClick={() => setCreating(true)}>
                <Plus />
                新建分组
              </Chip>
            )}
      </div>
      {open
        ? (
      // mousedown 阻止默认以保住输入框焦点，点击行不闪关浮层
            <div
              className={cn('absolute inset-x-0 top-full z-10', skin.container2)}
              onMouseDown={e => e.preventDefault()}
            >
              <Surface variant="menu" />
              <ScrollPane className="max-h-64 **:data-radix-scroll-area-viewport:max-h-64">
                {showNew
                  ? (
                      <Button
                        variant="ghost"
                        size="sm"
                        type="button"
                        className={cn(
                          'h-auto w-full justify-start text-left',
                          skin.action2,
                          highlightIndex === 0 && skin.action3,
                        )}
                        onClick={() => activateRow(0)}
                      >
                        <Plus />
                        <span className={skin.label}>
                          新建“
                          {trimmed}
                          ”并加入
                        </span>
                      </Button>
                    )
                  : null}
                {groups.length === 0 && !showNew
                  ? (
                      <div className={skin.hint}>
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
                      size="sm"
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
                        className={cn(
                          'flex shrink-0 items-center justify-center',
                          skin.label2,
                          on ? skin.spanBorderAccent : skin.spanBorderChipborder2,
                        )}
                      >
                        ✓
                      </span>
                      <span className={cn('min-w-0', skin.label)}>{g.name}</span>
                    </Button>
                  )
                })}
              </ScrollPane>
            </div>
          )
        : null}
    </div>
  )
}
