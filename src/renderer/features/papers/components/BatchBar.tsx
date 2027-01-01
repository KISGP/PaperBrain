/**
 * @description 多选批量操作条：打标签 / 加入分组 / 删除（二次确认）。选中 ≥1 篇时浮在列表顶部。
 */

import { useApp } from '@renderer/app/hooks/useApp'
import { Button } from '@renderer/components/ui/Button'
import { Input } from '@renderer/components/ui/Input'
import ScrollPane from '@renderer/components/ui/ScrollPane'
import { buildTagRows, ensureTagChain } from '@renderer/features/papers/lib/tagPicker'
import { cn } from '@renderer/lib/cn'
import { BatchBar as skin } from '@renderer/themes/parts/papers'
import Surface from '@renderer/themes/Surface'
import { buildTagIndex } from '@shared/lib/paperOrder'
import { effectiveTagColor } from '@shared/lib/tagColor'
import { type BulkPaperSpec } from '@shared/types'
import { FolderPlus, GripVertical, Plus, Tag as TagIcon, Trash2, X } from 'lucide-react'
import { useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import toast from 'react-hot-toast'

export default function BatchBar({
  spec,
  count,
  deleting,
  onDelete,
  onClear,
}: {
  /** 批量操作范围：全选为「查询 + 排除」，逐行为显式 id */
  spec: BulkPaperSpec
  /** 已选条数（全选时按查询总数减去排除项）。 */
  count: number
  deleting: boolean
  onDelete: () => void
  onClear: () => void
}) {
  const { tags, groups, bulkAddTag, bulkAddGroup } = useApp()
  const [menu, setMenu] = useState<'tag' | 'group' | null>(null)
  /** 标签索引（菜单行色点取有效色用） */
  const tagRows = useMemo(() => menu === 'tag'
    ? buildTagRows(tags)
    : [], [menu, tags])
  const tagIndex = useMemo(() => buildTagIndex(tags), [tags])
  const [applying, setApplying] = useState(false)
  const busy = applying || deleting
  const [newTag, setNewTag] = useState('')
  /** 拖动把手累计位移（相对默认底部居中位置） */
  const [offset, setOffset] = useState({ x: 0, y: 0 })
  const dragRef = useRef<{ px: number, py: number, ox: number, oy: number } | null>(null)

  /** 给范围内所有论文套用同一标签（已带的跳过），完成后清空选择 */
  const applyTag = async (tagId: string): Promise<void> => {
    setApplying(true)
    try {
      await bulkAddTag(tagId, spec)
      setMenu(null)
      onClear()
    }
    catch (e) {
      toast.error(String((e as Error)?.message || e))
    }
    finally {
      setApplying(false)
    }
  }

  /** 按斜杠路径逐级建链并将叶标签套用到所有选中论文。 */
  const createTag = async (): Promise<void> => {
    const path = newTag.trim()
    if (!path)
      return
    try {
      const leaf = await ensureTagChain(path)
      setNewTag('')
      if (leaf)
        await applyTag(leaf.id)
    }
    catch (e) {
      toast.error(String((e as Error)?.message || e))
    }
  }

  /** 把范围内全部论文加入某分组（服务端按范围展开），完成后清空选择 */
  const applyGroup = async (groupId: string): Promise<void> => {
    setApplying(true)
    try {
      await bulkAddGroup(groupId, spec)
      setMenu(null)
      onClear()
    }
    catch (e) {
      toast.error(String((e as Error)?.message || e))
    }
    finally {
      setApplying(false)
    }
  }

  const btn = skin.btn
  const panel
    = `absolute bottom-[calc(100%+0.25rem)] right-0 z-50 min-w-[11rem] ${skin.panel}`

  return (
    <>
      {createPortal(
        <div
          style={{ transform: `translate(calc(-50% + ${offset.x}px), ${offset.y}px)` }}
          className={cn('fixed bottom-6 left-1/2 z-100 flex items-center', skin.container)}
        >
          <Surface variant="floating" />
          <span
            role="button"
            aria-label="拖动"
            title="拖动"
            className={cn('flex h-5 w-6 cursor-grab touch-none items-center justify-center select-none active:cursor-grabbing', skin.hint)}
            onPointerDown={(e) => {
              e.preventDefault()
              e.currentTarget.setPointerCapture(e.pointerId)
              dragRef.current = {
                px: e.clientX,
                py: e.clientY,
                ox: offset.x,
                oy: offset.y,
              }
            }}
            onPointerMove={(e) => {
              const d = dragRef.current
              if (!d)
                return
              setOffset({ x: d.ox + (e.clientX - d.px), y: d.oy + (e.clientY - d.py) })
            }}
            onPointerUp={(e) => {
              dragRef.current = null
              e.currentTarget.releasePointerCapture?.(e.pointerId)
            }}
          >
            <GripVertical size={13} />
          </span>
          <span className={skin.secondary}>
            已选
            {' '}
            <span className={skin.label}>{count}</span>
            {' '}
            篇
          </span>
          <div className="relative">
            <Button
              variant="ghost"
              size="sm"
              type="button"
              className={btn}
              disabled={busy}
              onClick={() => setMenu(m => (m === 'tag'
                ? null
                : 'tag'))}
            >
              <TagIcon />
              打标签
            </Button>
            {menu === 'tag'
              ? (
                  <div className={panel}>
                    <Surface variant="menu" />
                    {tags.length > 0
                      ? (
                          <ScrollPane className={cn('max-h-[14rem] **:data-radix-scroll-area-viewport:max-h-[14rem]', skin.container2)}>
                            {tagRows.map(row => (
                              <Button
                                variant="ghost"
                                size="sm"
                                key={row.tag.id}
                                type="button"
                                disabled={busy}
                                className={cn('w-full justify-start text-left', skin.action)}
                                style={row.depth > 0
                                  ? { paddingLeft: `${0.5 + row.depth * 0.875}rem` }
                                  : undefined}
                                onClick={() => void applyTag(row.tag.id)}
                              >
                                <span
                                  className={cn('flex-none', skin.label2)}
                                  style={{
                                    background: effectiveTagColor(row.tag, tagIndex),
                                  }}
                                  aria-hidden="true"
                                />
                                <span className={cn('min-w-0', skin.label3)}>{row.tag.name}</span>
                              </Button>
                            ))}
                          </ScrollPane>
                        )
                      : (
                          <div className={skin.hint2}>暂无标签，可在下方新建。</div>
                        )}
                    <div className={cn('flex items-center', skin.divBorderT)}>
                      <Input
                        className={cn('h-7 min-w-0 flex-1', skin.Input)}
                        placeholder="新标签名或 A/B 路径…"
                        value={newTag}
                        onChange={e => setNewTag(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault()
                            void createTag()
                          }
                        }}
                      />
                      <Button
                        variant="ghost"
                        size="xs"
                        type="button"
                        disabled={busy}
                        onClick={() => void createTag()}
                      >
                        <Plus />
                        新建并套用
                      </Button>
                    </div>
                  </div>
                )
              : null}
          </div>
          <div className="relative">
            <Button
              variant="ghost"
              size="sm"
              type="button"
              className={btn}
              disabled={busy}
              onClick={() => setMenu(m => (m === 'group'
                ? null
                : 'group'))}
            >
              <FolderPlus />
              加入分组
            </Button>
            {menu === 'group'
              ? (
                  <div className={panel}>
                    <Surface variant="menu" />
                    {groups.length === 0
                      ? (
                          <div className={skin.hint2}>还没有分组。</div>
                        )
                      : (
                          groups.map(g => (
                            <Button
                              variant="ghost"
                              size="sm"
                              key={g.id}
                              type="button"
                              disabled={busy}
                              className={cn('w-full justify-start text-left', skin.action)}
                              onClick={() => void applyGroup(g.id)}
                            >
                              <span className={cn('min-w-0', skin.label3)}>{g.name}</span>
                            </Button>
                          ))
                        )}
                  </div>
                )
              : null}
          </div>
          <Button
            variant="ghost"
            size="sm"
            type="button"
            className={cn(btn, skin.ButtonTextDangerText)}
            disabled={busy}
            onClick={onDelete}
          >
            <Trash2 />
            删除
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label="清除选择"
            title="清除选择"
            className={skin.action2}
            onClick={onClear}
          >
            <X />
          </Button>
        </div>,
        document.body,
      )}
    </>
  )
}
