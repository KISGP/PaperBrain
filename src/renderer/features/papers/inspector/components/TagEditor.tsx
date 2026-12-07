/**
 * @description 标签编辑：chips（全路径显示，移除）+ 墙尾「+ 新建标签」chip 点击原地展开胶囊输入（聚焦树形浏览
 * 字典 / 输入过滤扁平候选 / 斜杠路径建链），失焦或 Esc 收起回 chip。
 * patch 全量提交 tagIds（服务端按 id 数组整体替换）；字典刷新统一走 server-changed 事件。
 */

import type { TagRow } from '@renderer/features/papers/lib/tagPicker'
import type { Paper, PaperPatch, Tag } from '@shared/types'
import { Button } from '@renderer/components/ui/Button'
import { Chip } from '@renderer/components/ui/Chip'
import { Input } from '@renderer/components/ui/Input'
import { buildTagRows, ensureTagChain, resolveTagPath } from '@renderer/features/papers/lib/tagPicker'
import { cn } from '@renderer/lib/cn'
import { buildTagIndex, tagPathIn } from '@shared/lib/paperOrder'
import { effectiveTagColor, tagChipFace } from '@shared/lib/tagColor'
import { Plus, X } from 'lucide-react'
import React, { useRef, useState } from 'react'
import toast from 'react-hot-toast'

export default function TagEditor({
  paper,
  tags,
  onPatch,
}: {
  paper: Paper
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
  const attached = paper.tagIds ?? []
  const attachedSet = new Set(attached)
  const trimmed = query.trim()
  // 无输入 = 树形浏览（已挂标签降级为结构祖先行）；有输入 = 按路径包含过滤的扁平候选
  const treeRows = buildTagRows(tags, attachedSet)
  const filteredRows = trimmed
    ? treeRows.filter(r => !r.structural && r.path.toLowerCase().includes(trimmed.toLowerCase()))
    : treeRows
  // 新建行仅在路径串在字典中不存在时出现（已存在的路径由候选行承接，防重名建签）
  const showNew = trimmed !== '' && !resolveTagPath(tags, trimmed)
  // 浮层可激活行（新建行置顶；结构行只展示不可激活，键盘导航只在可激活行间走）
  const menuRows: Array<{ kind: 'new' } | { kind: 'row', row: TagRow }> = [
    ...(showNew
      ? [
          { kind: 'new' as const },
        ]
      : []),
    ...filteredRows.filter(r => !r.structural).map(row => ({ kind: 'row' as const, row })),
  ]
  const highlightIndex = menuRows.length === 0
    ? -1
    : Math.min(highlight, menuRows.length - 1)
  const open = focused && menuRows.length > 0

  const attach = (tag: Tag): void => {
    if (attachedSet.has(tag.id))
      return
    onPatch(paper.id, {
      tags: [...attached, tag.id],
    })
  }
  const remove = (tag: Tag): void => {
    onPatch(paper.id, {
      tags: attached.filter(id => id !== tag.id),
    })
  }
  /** 斜杠路径逐级建链并挂叶（字典刷新由 add_tag 的 server-changed 事件统一驱动） */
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
      'h-auto w-full justify-start gap-1.5 px-2 py-1.25 text-left text-sm',
      muted ? 'cursor-default text-faint' : 'text-text',
      active && 'bg-hover',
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
      <div className="mb-1.5 flex flex-wrap items-center gap-1.5">
        {tags
          .filter(t => attachedSet.has(t.id))
          .map((t) => {
            const path = tagPathIn(tagIndex, t.id)
            // 父段串 = 全路径剥掉叶名与「 / 」连接串；父段弱色、分隔符更弱（同名叶消歧义）
            const parents = path !== t.name
              ? path.slice(0, path.length - t.name.length - 3)
              : ''
            return (
              <span
                className="inline-flex items-center gap-1.25 rounded-full py-1.25 pr-1.25 pl-2.5 text-xs whitespace-nowrap"
                style={tagChipFace(effectiveTagColor(t, tagIndex))}
                key={t.id}
              >
                {parents
                  ? (
                      <>
                        <span className="text-muted">{parents}</span>
                        <span className="text-faint">/</span>
                      </>
                    )
                  : null}
                {t.name}
                <Button
                  variant="ghost"
                  size="icon-2xs"
                  type="button"
                  className="rounded-full text-faint hover:bg-danger-soft hover:text-danger-text [&_svg]:size-2.5"
                  aria-label={`移除标签 ${path}`}
                  onClick={() => remove(t)}
                >
                  <X />
                </Button>
              </span>
            )
          })}
        {creating
          ? (
              <Input
                ref={inputRef}
                size="inline"
                autoFocus
                className="h-pane-label w-40 rounded-full border-accent-line px-3 py-0 text-sm"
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
              <Chip className="gap-1 text-muted" onClick={() => setCreating(true)}>
                <Plus />
                新建标签
              </Chip>
            )}
      </div>
      {open
        ? (
      // mousedown 阻止默认以保住输入框焦点，点击行不闪关浮层
            <div
              className="absolute inset-x-0 top-full z-10 mt-1 max-h-64 overflow-y-auto rounded-md border border-panel-border bg-panel p-1 shadow-pb-float"
              onMouseDown={e => e.preventDefault()}
            >
              {showNew
                ? (
                    <Button
                      variant="ghost"
                      size="sm"
                      type="button"
                      className={cn(
                        'h-auto w-full justify-start gap-1.5 px-2 py-1.25 text-left text-sm',
                        highlightIndex === 0 && 'bg-hover',
                      )}
                      onClick={() => activateRow(0)}
                    >
                      <Plus />
                      <span className="truncate">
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
                            className="size-2 flex-none rounded-full"
                            style={{
                              background: effectiveTagColor(row.tag, tagIndex),
                            }}
                            aria-hidden="true"
                          />
                        )
                      : null}
                    {flat && row.path !== row.tag.name
                      ? (
                          <span className="min-w-0 truncate text-faint">
                            {row.path.slice(0, row.path.length - row.tag.name.length)}
                          </span>
                        )
                      : null}
                    <span className="min-w-0 truncate">{row.tag.name}</span>
                  </Button>
                )
              })}
            </div>
          )
        : null}
    </div>
  )
}
