import type { Paper, PaperPatch, Tag } from '@shared/types'
import type { TagRow } from '../../lib/tagPicker'
import { buildTagIndex, tagPathIn } from '@shared/lib/paperOrder'
import { Plus, X } from 'lucide-react'
// 标签编辑：chips（全路径显示，移除）+ 常驻输入行（聚焦树形浏览字典 / 输入过滤扁平候选 / 斜杠路径建链）。
// patch 全量提交 tagIds（服务端按 id 数组整体替换）；字典刷新统一走 server-changed 事件。
import React, { useRef, useState } from 'react'
import toast from 'react-hot-toast'
import { Button } from '@/components/ui/Button'
import { buildTagRows, ensureTagChain, resolveTagPath } from '../../lib/tagPicker'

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
    `flex w-full items-center gap-1.5 rounded border-0 bg-transparent px-2 py-1.25 text-left text-sm ${
      muted ? 'cursor-default text-faint' : 'cursor-pointer text-text'
    }${active ? ' bg-hover' : ''}`

  return (
    <div>
      {attached.length > 0
        ? (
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
                      className="inline-flex items-center gap-1.25 whitespace-nowrap rounded-full bg-chipbg py-1.25 pl-2.5 pr-1.25 text-xs text-text"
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
                        size="icon-xs"
                        type="button"
                        className="size-4 rounded-full p-0 text-faint hover:bg-danger-soft hover:text-danger-text [&_svg]:size-2.5"
                        aria-label={`移除标签 ${path}`}
                        onClick={() => remove(t)}
                      >
                        <X size={10} />
                      </Button>
                    </span>
                  )
                })}
            </div>
          )
        : null}
      <div className="relative">
        <input
          ref={inputRef}
          className="w-full cursor-text rounded-none border-0 border-b border-panel-border bg-transparent px-0 py-1.25 text-sm text-text outline-none transition-colors placeholder:text-faint focus:border-accent-line"
          placeholder="搜索或新建标签…"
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
                className="absolute inset-x-0 top-full z-10 mt-1 max-h-64 overflow-y-auto rounded-md border border-panel-border bg-panel p-1 shadow-pb-float"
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
    </div>
  )
}
