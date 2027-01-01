/**
 * @description 标签编辑：chips（全路径显示，移除）+ 墙尾「+ 新建标签」chip 点击原地展开胶囊输入（聚焦树形浏览
 * 字典 / 输入过滤扁平候选 / 斜杠路径建链），失焦或 Esc 收起回 chip。
 * 标签合并显示，编辑只提交可编辑的用户挂载。
 */

import { Button } from '@renderer/components/ui/Button'
import { Chip } from '@renderer/components/ui/Chip'
import { Input } from '@renderer/components/ui/Input'
import ScrollPane from '@renderer/components/ui/ScrollPane'
import { TagChip } from '@renderer/components/ui/TagChip'
import { buildTagRows, ensureTagChain, resolveTagPath, type TagRow } from '@renderer/features/papers/lib/tagPicker'
import { cn } from '@renderer/lib/cn'
import { TagEditor as skin } from '@renderer/themes/parts/papers'
import Surface from '@renderer/themes/Surface'
import { buildTagIndex, tagPathIn } from '@shared/lib/paperOrder'
import { effectiveTagColor } from '@shared/lib/tagColor'
import { type PaperDetail, type PaperPatch, type Tag } from '@shared/types'
import { Plus } from 'lucide-react'
import React, { useRef, useState } from 'react'
import toast from 'react-hot-toast'

export default function TagEditor({
  paper,
  tags,
  onPatch,
}: {
  paper: PaperDetail
  tags: Tag[]
  onPatch: (id: string, patch: PaperPatch) => void
}) {
  const [query, setQuery] = useState('')
  const [focused, setFocused] = useState(false)
  const [creating, setCreating] = useState(false)
  const [highlight, setHighlight] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)
  /** 标签索引：chips 全路径显示用（一次构建，避免逐标签重建） */
  const tagIndex = React.useMemo(() => buildTagIndex(tags), [tags])
  const attached = React.useMemo(() => paper.tagIds ?? [], [paper.tagIds])
  const attachedSet = React.useMemo(() => new Set(attached), [attached])
  const editableSet = new Set(paper.editableTagIds ?? [])
  const trimmed = query.trim()
  // 无输入 = 树形浏览（已挂标签降级为结构祖先行）；有输入 = 按路径包含过滤的扁平候选
  const treeRows = React.useMemo(() => buildTagRows(tags, attachedSet), [tags, attachedSet])
  const filteredRows = React.useMemo(() => trimmed
    ? treeRows.filter(r => !r.structural && r.path.toLowerCase().includes(trimmed.toLowerCase()))
    : treeRows, [treeRows, trimmed])
  // 新建行仅在路径串在字典中不存在时出现（已存在的路径由候选行承接，防重名建签）
  const showNew = React.useMemo(() => trimmed !== '' && !resolveTagPath(tags, trimmed), [tags, trimmed])
  // 浮层可激活行（新建行置顶；结构行只展示不可激活，键盘导航只在可激活行间走）
  const menuRows = React.useMemo<Array<{ kind: 'new' } | { kind: 'row', row: TagRow }>>(() => [
    ...(showNew
      ? [
          { kind: 'new' as const },
        ]
      : []),
    ...filteredRows.filter(r => !r.structural).map(row => ({ kind: 'row' as const, row })),
  ], [filteredRows, showNew])
  const highlightIndex = menuRows.length === 0
    ? -1
    : Math.min(highlight, menuRows.length - 1)
  const open = focused && menuRows.length > 0

  const attach = (tag: Tag): void => {
    if (attachedSet.has(tag.id))
      return
    onPatch(paper.id, {
      tagChange: { tagId: tag.id, action: 'add' },
    })
  }
  const remove = (tag: Tag): void => {
    onPatch(paper.id, {
      tagChange: { tagId: tag.id, action: 'remove' },
    })
  }
  /** 斜杠路径逐级建链并挂叶，字典随标签创建事件刷新。 */
  const createFromPath = async (path: string): Promise<void> => {
    try {
      const leaf = await ensureTagChain(path)
      if (!leaf)
        return
      attach(leaf)
      setQuery('')
    }
    catch (e) {
      toast.error(String((e as Error)?.message || e))
    }
  }
  /** 激活浮层第 index 项：新建行走路径建链，候选行挂上标签 */
  const activateRow = (index: number): void => {
    const item = menuRows[index]
    if (!item)
      return
    if (item.kind === 'new')
      void createFromPath(trimmed)
    else attach(item.row.tag)
  }
  const rowCls = (active: boolean, muted?: boolean): string =>
    cn(
      'h-auto w-full justify-start text-left',
      skin.rowCls,
      muted
        ? ['cursor-default', skin.rowCls2]
        : skin.rowCls3,
      active && skin.rowCls4,
    )
  /** 收起胶囊输入回 chip：清过滤词与高亮（挂签成功后不收，支持连续挂） */
  const collapse = (): void => {
    setCreating(false)
    setFocused(false)
    setQuery('')
    setHighlight(0)
  }

  return (
    <div className="relative">
      <div className={cn('flex flex-wrap items-center', skin.container)}>
        {tags
          .filter(t => attachedSet.has(t.id))
          .map(t => (
            <TagChip
              key={t.id}
              tag={t}
              tagIndex={tagIndex}
              removable={editableSet.has(t.id)}
              removeLabel={`移除标签 ${tagPathIn(tagIndex, t.id)}`}
              onRemove={() => remove(t)}
            />
          ))}
        {creating
          ? (
              <Input
                ref={inputRef}
                size="inline"
                autoFocus
                className={cn('h-pane-label w-40', skin.Input)}
                placeholder="搜索或新建标签…"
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
                新建标签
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
                          skin.action,
                          highlightIndex === 0 && skin.action2,
                        )}
                        onClick={() => activateRow(0)}
                      >
                        <Plus />
                        <span className={skin.label}>
                          新建“
                          {trimmed}
                          ”
                        </span>
                      </Button>
                    )
                  : null}
                {(trimmed ? filteredRows : treeRows).map((row) => {
                  const item = menuRows[highlightIndex]
                  const active = !!item && item.kind === 'row' && item.row === row
                  const flat = trimmed !== ''
                  return (
                    <Button
                      variant="ghost"
                      size="sm"
                      key={row.tag.id}
                      type="button"
                      className={rowCls(active, row.structural)}
                      style={flat
                        ? undefined
                        : { paddingLeft: `${0.5 + row.depth * 0.75}rem` }}
                      onClick={() => {
                        if (!row.structural) {
                          const idx = menuRows.findIndex(m => m.kind === 'row' && m.row === row)
                          if (idx >= 0)
                            activateRow(idx)
                        }
                      }}
                    >
                      {!row.structural
                        ? (
                            <span
                              className={cn('flex-none', skin.label2)}
                              style={{
                                background: effectiveTagColor(row.tag, tagIndex),
                              }}
                              aria-hidden="true"
                            />
                          )
                        : null}
                      {flat && row.path !== row.tag.name
                        ? (
                            <span className={cn('min-w-0', skin.hint)}>
                              {row.path.slice(0, row.path.length - row.tag.name.length)}
                            </span>
                          )
                        : null}
                      <span className={cn('min-w-0', skin.label)}>{row.tag.name}</span>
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
