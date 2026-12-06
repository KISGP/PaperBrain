import { buildTagIndex } from '@shared/lib/paperOrder'
import { effectiveTagColor } from '@shared/lib/tagColor'
import { FolderPlus, GripVertical, Plus, Tag as TagIcon, Trash2, X } from 'lucide-react'
// 多选批量操作条：打标签 / 加入分组 / 删除（二次确认）。选中 ≥1 篇时浮在列表顶部。
import { useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import toast from 'react-hot-toast'
import { useApp } from '@/app/hooks/useApp'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { cn } from '@/lib/cn'
import { buildTagRows, ensureTagChain } from '../lib/tagPicker'
import { PaperDeleteDialog } from './PaperDeleteDialog'

export default function BatchBar({
  spec,
  count,
  onClear,
}: {
  /** 批量操作范围：全选为「查询 + 排除」，逐行为显式 id */
  spec: Record<string, unknown>
  /** 已选条数（全选按全库总数减排除） */
  count: number
  onClear: () => void
}) {
  const { tags, groups, bulkAddTag, bulkAddGroup, bulkDelete } = useApp()
  const [menu, setMenu] = useState<'tag' | 'group' | null>(null)
  /** 标签索引（菜单行色点取有效色用） */
  const tagIndex = useMemo(() => buildTagIndex(tags), [tags])
  const [confirmDel, setConfirmDel] = useState(false)
  const [busy, setBusy] = useState(false)
  const [newTag, setNewTag] = useState('')
  /** 拖动把手累计位移（相对默认底部居中位置） */
  const [offset, setOffset] = useState({ x: 0, y: 0 })
  const dragRef = useRef<{ px: number, py: number, ox: number, oy: number } | null>(null)

  /** 给范围内所有论文套用同一标签（已带的跳过），完成后清空选择 */
  const applyTag = async (tagId: string): Promise<void> => {
    setBusy(true)
    try {
      await bulkAddTag(tagId, spec)
      setMenu(null)
      onClear()
    }
    catch (e) {
      toast.error(String((e as Error)?.message || e))
    }
    finally {
      setBusy(false)
    }
  }

  /** 按斜杠路径逐级建链（单名=顶级）并把叶标签套用到所有选中（字典刷新由 server-changed 事件统一驱动） */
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
    setBusy(true)
    try {
      await bulkAddGroup(groupId, spec)
      setMenu(null)
      onClear()
    }
    catch (e) {
      toast.error(String((e as Error)?.message || e))
    }
    finally {
      setBusy(false)
    }
  }

  /** 按范围批量删除后清空选择 */
  const doDelete = async (): Promise<void> => {
    setBusy(true)
    try {
      const deleted = await bulkDelete(spec)
      toast.success(`已删除 ${deleted} 篇论文`)
      setConfirmDel(false)
      onClear()
    }
    catch (e) {
      toast.error(String((e as Error)?.message || e))
    }
    finally {
      setBusy(false)
    }
  }

  const btn = 'gap-1 px-2'
  const panel
    = 'absolute bottom-[calc(100%+0.25rem)] right-0 z-50 min-w-[11rem] rounded-md border border-panel-border bg-panel p-1 text-base text-text shadow-pb-float'

  return (
    <>
      {createPortal(
        <div
          style={{ transform: `translate(calc(-50% + ${offset.x}px), ${offset.y}px)` }}
          className="fixed bottom-6 left-1/2 z-100 flex items-center gap-1 rounded-full border border-panel-border bg-panel px-2 py-1 shadow-pb-float"
        >
          <span
            role="button"
            aria-label="拖动"
            title="拖动"
            className="mr-0.5 flex h-5 w-6 cursor-grab touch-none select-none items-center justify-center text-faint hover:text-muted active:cursor-grabbing"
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
          <span className="px-1 text-sm text-muted">
            已选
            {' '}
            <span className="tabular-nums text-text">{count}</span>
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
                    {tags.length > 0
                      ? (
                          <div className="mb-1 max-h-[14rem] overflow-y-auto">
                            {buildTagRows(tags).map(row => (
                              <Button
                                variant="ghost"
                                size="sm"
                                key={row.tag.id}
                                type="button"
                                disabled={busy}
                                className="w-full justify-start gap-2 px-2 text-left"
                                style={row.depth > 0
                                  ? { paddingLeft: `${0.5 + row.depth * 0.875}rem` }
                                  : undefined}
                                onClick={() => void applyTag(row.tag.id)}
                              >
                                <span
                                  className="size-2 flex-none rounded-full"
                                  style={{
                                    background: effectiveTagColor(row.tag, tagIndex),
                                  }}
                                  aria-hidden="true"
                                />
                                <span className="min-w-0 truncate">{row.tag.name}</span>
                              </Button>
                            ))}
                          </div>
                        )
                      : (
                          <div className="px-1 py-1 text-sm text-faint">暂无标签，可在下方新建。</div>
                        )}
                    <div className="flex items-center gap-1 border-t border-hairline pt-1">
                      <Input
                        className="h-7 min-w-0 flex-1 px-2 text-sm"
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
                    {groups.length === 0
                      ? (
                          <div className="px-1 py-1 text-sm text-faint">还没有分组。</div>
                        )
                      : (
                          groups.map(g => (
                            <Button
                              variant="ghost"
                              size="sm"
                              key={g.id}
                              type="button"
                              disabled={busy}
                              className="w-full justify-start gap-2 px-2 text-left"
                              onClick={() => void applyGroup(g.id)}
                            >
                              <span className="min-w-0 truncate">{g.name}</span>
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
            className={cn(btn, 'text-danger-text')}
            disabled={busy}
            onClick={() => setConfirmDel(true)}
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
            className="ml-1 rounded-full"
            onClick={onClear}
          >
            <X />
          </Button>
        </div>,
        document.body,
      )}

      {confirmDel
        ? (
            <PaperDeleteDialog
              count={count}
              busy={busy}
              onConfirm={() => void doDelete()}
              onCancel={() => setConfirmDel(false)}
            />
          )
        : null}
    </>
  )
}
