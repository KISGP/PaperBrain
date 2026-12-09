/**
 * @description 阅读器侧栏「标注」tab：批注列表。
 * 交互原则：实体按钮优先——多选用条目前置复选框、合并/删除用按钮条，不做 Ctrl/⌘+点等键鼠组合；点击条目本体 = 跳页定位高亮。
 * 改色：右键条目弹 radix 颜色菜单（内置四色+用户色），另有「改为高亮/下划线」与下划线样式（直线/波浪）子菜单；下划线条目摘录带同色下划线装饰。
 */

import * as ContextMenu from '@radix-ui/react-context-menu'
import { Button } from '@renderer/components/ui/Button'
import { Textarea } from '@renderer/components/ui/Textarea'
import { cn } from '@renderer/lib/cn'
import { type AnnColor, DEFAULT_ANN_COLOR } from '@shared/lib/annColors'
import { type Annotation, type AnnotationKind } from '@shared/types'
import { CheckSquare, Merge, Pencil, Square, Trash2 } from 'lucide-react'
import React, { useState } from 'react'

function firstPageOf(a: Annotation): number {
  return a.segments && a.segments.length
    ? a.segments[0].page
    : 0
}

/**
 * @description 摘录文本：取第一段非空 text，压平空白。
 */
function excerptOf(a: Annotation): string {
  const t = (a.segments || []).map(s => s.text || '').find(x => x.trim())
  return (t || '').replace(/\s+/g, ' ').trim()
}

// 操作条钮只覆盖内边距：防 CJK 文本被 flex 压成逐字竖排所需的 nowrap 与不收缩由 Button 基类提供
const ACT_BTN = 'px-1.5'

function AnnotationList({
  annotations,
  userColors,
  onJump,
  onMerge,
  onDeleteMany,
  onUpdateColor,
  onUpdateMeta,
  onUpdateComment,
}: {
  annotations: Annotation[]
  /** 标注色板（settings 整表；条目 desc 供色块悬停提示） */
  userColors: AnnColor[]
  onJump: (a: Annotation) => void
  onMerge: (ids: string[]) => void
  onDeleteMany: (ids: string[]) => void
  onUpdateColor: (id: string, color: string) => void
  onUpdateMeta: (
    id: string,
    patch: { kind?: string, style?: string | null },
  ) => void
  onUpdateComment: (id: string, comment: string) => void
}) {
  const [selected, setSelected] = useState<Set<string>>(() => new Set())
  const [confirmDel, setConfirmDel] = useState(false)
  // 行内纯文本编辑笔记的条目 id（null = 非编辑态）
  const [editingId, setEditingId] = useState<string | null>(null)
  const PALETTE: AnnColor[] = userColors

  // 列表数据变化（合并/删除后）时清掉已不存在的选择，避免悬空 id
  const [previousAnnotations, setPreviousAnnotations] = useState(annotations)
  if (previousAnnotations !== annotations) {
    setPreviousAnnotations(annotations)
    setSelected((prev) => {
      const ids = new Set(annotations.map(a => a.id))
      const next = new Set([...prev].filter(id => ids.has(id)))
      return next.size === prev.size
        ? prev
        : next
    })
  }
  if (selected.size === 0 && confirmDel)
    setConfirmDel(false)

  const toggle = (id: string) =>
    setSelected((prev) => {
      const n = new Set(prev)
      if (n.has(id))
        n.delete(id)
      else n.add(id)
      return n
    })

  const doDelete = () => {
    onDeleteMany([...selected])
    setSelected(new Set())
    setConfirmDel(false)
  }

  return (
    <div className="flex size-full flex-none flex-col bg-panel">
      {/* 实体按钮操作条：全选 / 清除 / 合并所选 / 删除所选（两步确认） */}
      <div className="flex flex-none items-center gap-1 border-b border-hairline px-2 py-1.5">
        <Button
          variant="ghost"
          type="button"
          size="xs"
          className={ACT_BTN}
          disabled={annotations.length === 0}
          onClick={() => setSelected(new Set(annotations.map(a => a.id)))}
        >
          <CheckSquare />
          全选
        </Button>
        <Button
          variant="ghost"
          type="button"
          size="xs"
          className={ACT_BTN}
          disabled={selected.size === 0}
          onClick={() => setSelected(new Set())}
        >
          <Square />
          清除
        </Button>
        <div className="flex-1" />
        {!confirmDel && (
          <Button
            variant="ghost"
            type="button"
            size="xs"
            className={ACT_BTN}
            disabled={selected.size < 2 || annotations.some(a => selected.has(a.id) && a.kind === 'text')}
            title={annotations.some(a => selected.has(a.id) && a.kind === 'text')
              ? '文字标注不能合并'
              : '合并所选批注'}
            onClick={() => onMerge([...selected])}
          >
            <Merge />
            合并
            {selected.size >= 2
              ? ` ${selected.size}`
              : ''}
          </Button>
        )}
        {confirmDel
          ? (
              <>
                <Button
                  variant="destructive"
                  type="button"
                  size="xs"
                  autoFocus
                  className={ACT_BTN}
                  onClick={doDelete}
                >
                  <Trash2 />
                  删除
                  {' '}
                  {selected.size}
                  {' '}
                  条
                </Button>
                <Button
                  variant="ghost"
                  type="button"
                  size="xs"
                  className={ACT_BTN}
                  onClick={() => setConfirmDel(false)}
                >
                  取消
                </Button>
              </>
            )
          : (
              <Button
                variant="ghost"
                type="button"
                size="xs"
                className={cn(ACT_BTN, 'text-danger-text hover:bg-danger/15 hover:text-danger')}
                disabled={selected.size === 0}
                title="删除所选批注"
                onClick={() => setConfirmDel(true)}
              >
                <Trash2 />
                删除
                {selected.size > 0
                  ? ` ${selected.size}`
                  : ''}
              </Button>
            )}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto p-1.5">
        {annotations.length === 0
          ? (
              <div className="p-4 text-center text-sm text-faint">
                本文档暂无标注
              </div>
            )
          : (
              annotations.map((a) => {
                const checked = selected.has(a.id)
                const excerpt = excerptOf(a)
                const underline = a.kind === 'underline'
                const wavy = underline && a.style === 'squiggly'
                const color = a.color || DEFAULT_ANN_COLOR
                return (
                  <ContextMenu.Root key={a.id}>
                    <ContextMenu.Trigger asChild>
                      <div
                        className={cn(
                          'group relative mb-0.5 flex items-start gap-1.5 rounded p-1',
                          checked ? 'bg-active' : 'hover:bg-hover',
                        )}
                      >
                        {/* 复选框 = 唯一的选择入口（实体按钮） */}
                        <Button
                          variant="ghost"
                          type="button"
                          role="checkbox"
                          aria-checked={checked}
                          aria-label={`选中第 ${firstPageOf(a)} 页的批注`}
                          className={cn(
                            'mt-0.5 size-3.5 flex-none rounded border p-0 transition-colors',
                            checked
                              ? 'border-accent bg-accent text-white'
                              : 'border-panel-border bg-panel hover:border-accent',
                          )}
                          onClick={() => toggle(a.id)}
                        >
                          {checked && (
                            <svg
                              viewBox="0 0 10 10"
                              className="size-2.5"
                              fill="none"
                              stroke="currentColor"
                              strokeWidth={1.8}
                            >
                              <path
                                d="M2 5.2 L4.2 7.4 L8 3"
                                strokeLinecap="round"
                                strokeLinejoin="round"
                              />
                            </svg>
                          )}
                        </Button>

                        {/* 条目本体：摘录行点击 = 跳页定位；笔记完整显示、点击行内纯文本编辑 */}
                        <div
                          className="flex min-w-0 flex-1 items-start gap-1.5"
                          onClick={() => onJump(a)}
                        >
                          <span
                            className="mt-0.5 h-pane-label w-0.75 flex-none rounded-full"
                            style={{ background: color }}
                            aria-hidden
                          />
                          <div className="min-w-0 flex-1">
                            <div
                              className="cursor-pointer"
                              onClick={() => onJump(a)}
                            >
                              {excerpt
                                ? (
                                    <div
                                      className="line-clamp-2 text-sm leading-snug text-text"
                                      style={
                                        underline
                                          ? {
                                              textDecorationLine: 'underline',
                                              textDecorationColor: color,
                                              textDecorationStyle: wavy
                                                ? 'wavy'
                                                : 'solid',
                                              textDecorationThickness: 2,
                                              textUnderlineOffset: 2,
                                            }
                                          : undefined
                                      }
                                    >
                                      {excerpt}
                                    </div>
                                  )
                                : (
                                    <div className="text-sm leading-snug text-muted">
                                      第
                                      {' '}
                                      {firstPageOf(a)}
                                      {' '}
                                      页批注
                                    </div>
                                  )}
                            </div>
                            {editingId === a.id
                              ? (
                                  <Textarea
                                    autoFocus
                                    size="inline"
                                    className="min-h-0 py-0.5"
                                    defaultValue={a.comment || ''}
                                    placeholder="添加笔记…"
                                    rows={1}
                                    ref={(el) => {
                                      if (el) {
                                        el.style.height = 'auto'
                                        el.style.height = `${el.scrollHeight}px`
                                      }
                                    }}
                                    onInput={(ev) => {
                                      const t = ev.currentTarget
                                      t.style.height = 'auto'
                                      t.style.height = `${t.scrollHeight}px`
                                    }}
                                    onClick={ev => ev.stopPropagation()}
                                    onBlur={(ev) => {
                                      if ((a.comment || '') !== ev.currentTarget.value)
                                        onUpdateComment(a.id, ev.currentTarget.value)
                                      setEditingId(null)
                                    }}
                                    onKeyDown={(ev) => {
                                      if (ev.key === 'Escape') {
                                        ev.preventDefault()
                                        ev.currentTarget.value = a.comment || ''
                                        setEditingId(null)
                                      }
                                    }}
                                  />
                                )
                              : (
                                  <div
                                    className={cn(
                                      a.comment
                                        ? 'wrap-break-word whitespace-pre-wrap text-text'
                                        : 'text-faint',
                                      'mt-0.5 cursor-text text-xs leading-snug',
                                    )}
                                    onClick={(ev) => {
                                      ev.stopPropagation()
                                      setEditingId(a.id)
                                    }}
                                  >
                                    {a.comment || '添加笔记…'}
                                  </div>
                                )}
                          </div>
                          <span className="flex-none pt-0.5 text-2xs text-faint tabular-nums">
                            {firstPageOf(a)}
                          </span>
                        </div>
                      </div>
                    </ContextMenu.Trigger>
                    <ContextMenu.Portal>
                      <ContextMenu.Content className="z-50 min-w-30 rounded-md border border-panel-border bg-panel p-1 text-sm text-text shadow-pb-float">
                        <ContextMenu.Sub>
                          <ContextMenu.SubTrigger className="flex cursor-pointer items-center gap-2 rounded px-2 py-1.5 outline-none select-none data-highlighted:bg-hover data-[state=open]:bg-hover">
                            <Pencil size={12} className="text-muted" />
                            修改批注颜色
                          </ContextMenu.SubTrigger>
                          <ContextMenu.Portal>
                            <ContextMenu.SubContent className="z-50 min-w-9 rounded-md border border-panel-border bg-panel p-1.5 shadow-pb-float">
                              <div className="grid grid-cols-2 gap-1.5">
                                {PALETTE.map(c => (
                                  <ContextMenu.Item
                                    key={c.c}
                                    className="flex size-7 cursor-pointer items-center justify-center rounded outline-none select-none data-highlighted:bg-hover"
                                    onSelect={() => {
                                      if (a.color !== c.c)
                                        onUpdateColor(a.id, c.c)
                                    }}
                                  >
                                    <span
                                      className={cn(
                                        'size-4 rounded-full',
                                        a.color === c.c
                                          ? 'ring-[1.5px] ring-text'
                                          : 'ring-1 ring-black/10',
                                      )}
                                      style={{ background: c.c }}
                                    />
                                  </ContextMenu.Item>
                                ))}
                              </div>
                            </ContextMenu.SubContent>
                          </ContextMenu.Portal>
                        </ContextMenu.Sub>
                        {a.kind !== 'text' && (
                          <ContextMenu.Item
                            className="flex cursor-pointer items-center rounded px-2 py-1.5 outline-none select-none data-highlighted:bg-hover"
                            onSelect={() => {
                              const next: AnnotationKind
                                = a.kind === 'underline'
                                  ? 'highlight'
                                  : 'underline'
                              if ((a.kind || 'highlight') !== next)
                                onUpdateMeta(a.id, { kind: next })
                            }}
                          >
                            {a.kind === 'underline'
                              ? '改为高亮'
                              : '改为下划线'}
                          </ContextMenu.Item>
                        )}
                        {underline && (
                          <ContextMenu.Sub>
                            <ContextMenu.SubTrigger className="flex cursor-pointer items-center rounded px-2 py-1.5 outline-none select-none data-highlighted:bg-hover data-[state=open]:bg-hover">
                              下划线样式
                            </ContextMenu.SubTrigger>
                            <ContextMenu.Portal>
                              <ContextMenu.SubContent className="z-50 min-w-20 rounded-md border border-panel-border bg-panel p-1 shadow-pb-float">
                                {(
                                  [
                                    { key: 'straight', label: '直线' },
                                    { key: 'squiggly', label: '波浪线' },
                                  ] as const
                                ).map(s => (
                                  <ContextMenu.Item
                                    key={s.key}
                                    className={cn(
                                      'flex cursor-pointer items-center gap-2 rounded px-2 py-1.5 outline-none select-none data-highlighted:bg-hover ',
                                      (a.style || 'straight') === s.key
                                        ? 'text-accent'
                                        : '',
                                    )}
                                    onSelect={() => {
                                      if ((a.style || 'straight') !== s.key) {
                                        onUpdateMeta(a.id, {
                                          style:
                                        s.key === 'straight'
                                          ? null
                                          : 'squiggly',
                                        })
                                      }
                                    }}
                                  >
                                    {s.key === 'straight'
                                      ? (
                                          <svg
                                            width="16"
                                            height="10"
                                            viewBox="0 0 16 10"
                                            className="flex-none"
                                          >
                                            <path
                                              d="M1 5 H15"
                                              stroke="currentColor"
                                              strokeWidth={1.4}
                                              fill="none"
                                            />
                                          </svg>
                                        )
                                      : (
                                          <svg
                                            width="16"
                                            height="10"
                                            viewBox="0 0 16 10"
                                            className="flex-none"
                                          >
                                            <path
                                              d="M1 5 q1.5 -4 3 0 t3 0 t3 0 t3 0"
                                              stroke="currentColor"
                                              strokeWidth={1.2}
                                              fill="none"
                                            />
                                          </svg>
                                        )}
                                    {s.label}
                                  </ContextMenu.Item>
                                ))}
                              </ContextMenu.SubContent>
                            </ContextMenu.Portal>
                          </ContextMenu.Sub>
                        )}
                      </ContextMenu.Content>
                    </ContextMenu.Portal>
                  </ContextMenu.Root>
                )
              })
            )}
      </div>
    </div>
  )
}

// React.memo：列表数据与回调均稳定引用，几何/缩放更新不再触发整列表重渲染
export default React.memo(AnnotationList)
