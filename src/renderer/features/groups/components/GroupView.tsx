import type { Paper } from '@shared/types'
import { Pencil, Plus, Trash2 } from 'lucide-react'
// 分组视图：保留分组管理顶栏，成员论文列表复用完整论文列表行为。
import { useCallback, useRef, useState } from 'react'
import toast from 'react-hot-toast'
import { useApp } from '@/app/hooks/useApp'
import { Button } from '@/components/ui/Button'
import ConfirmDialog from '@/components/widget/ConfirmDialog'
import PaperList from '@/features/papers/components/PaperList'
import { INLINE_INPUT_CLS } from '@/styles/formField'
import { OVERLAY_Z } from '@/styles/overlayZ'
import AddMembersPicker from './AddMembersPicker'

export default function GroupView() {
  const {
    groups,
    groupCounts,
    clearPaperRows,
    activeGroupId,
    renameGroup,
    deleteGroup,
    removeFromGroup,
  } = useApp()
  const group = groups.find(g => g.id === activeGroupId) ?? null
  const groupCount = group
    ? (groupCounts[group.id] ?? 0)
    : 0

  const [renaming, setRenaming] = useState(false)
  const [name, setName] = useState('')
  const [confirmDel, setConfirmDel] = useState(false)
  const [adding, setAdding] = useState(false)
  const inputRef = useRef<HTMLInputElement | null>(null)

  /** 行内「移出分组」：失败 toast，论文本体不动 */
  const onRemoveFromGroup = useCallback(
    (p: Paper) => {
      if (!group)
        return
      removeFromGroup(group.id, p.id).catch(e =>
        toast.error(String((e as Error)?.message || e)),
      )
    },
    [group, removeFromGroup],
  )

  /** 提交重命名：空名视为取消；重名冲突 toast 后保留编辑态由用户改 */
  const commitRename = async (): Promise<void> => {
    if (!group)
      return
    const trimmed = name.trim()
    setRenaming(false)
    if (!trimmed || trimmed === group.name)
      return
    try {
      await renameGroup(group.id, trimmed)
    }
    catch (e) {
      toast.error(String((e as Error)?.message || e))
    }
  }

  const startRename = useCallback(() => {
    if (!group)
      return
    setName(group.name)
    setRenaming(true)
    // 输入框挂载后聚焦并全选，便于整体替换
    requestAnimationFrame(() => {
      inputRef.current?.select()
    })
  }, [group])

  /** 确认删除分组：成员论文保留在库中；成功后 useApp 会退回列表视图 */
  const confirmDelete = async (): Promise<void> => {
    if (!group)
      return
    setConfirmDel(false)
    try {
      await deleteGroup(group.id)
    }
    catch (e) {
      toast.error(String((e as Error)?.message || e))
    }
  }

  /** 分组管理按钮在内容区工具行展示 */
  const groupActions = (
    <div className="flex flex-none items-center gap-1 [-webkit-app-region:no-drag]">
      <Button
        variant="ghost"
        type="button"
        title="添加到此分组"
        aria-label="添加到此分组"
        onClick={() => setAdding(true)}
        className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-md border-0 bg-transparent text-muted hover:bg-hover hover:text-text active:bg-active"
      >
        <Plus size={16} />
      </Button>
      <Button
        variant="ghost"
        type="button"
        title="重命名"
        aria-label="重命名"
        onClick={startRename}
        className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-md border-0 bg-transparent text-muted hover:bg-hover hover:text-text active:bg-active"
      >
        <Pencil size={16} />
      </Button>
      <Button
        variant="ghost"
        type="button"
        title="删除分组"
        aria-label="删除分组"
        onClick={() => setConfirmDel(true)}
        className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-md border-0 bg-transparent text-muted hover:bg-hover hover:text-text active:bg-active"
      >
        <Trash2 size={16} />
      </Button>
    </div>
  )

  if (!group) {
    return (
      <div className="absolute inset-0 flex items-center justify-center bg-panel">
        <span className="text-sm text-faint">分组不存在或已被删除</span>
      </div>
    )
  }

  return (
    <div className="absolute inset-0 flex flex-col overflow-hidden bg-panel">
      {/* 成员列表复用完整论文列表，查询范围限定为当前分组。 */}
      <div className="relative min-h-0 flex-1">
        <PaperList
          key={group.id}
          onBackground={clearPaperRows}
          filter={{ groupId: group.id }}
          onRemoveFromGroup={onRemoveFromGroup}
          emptyText="此分组还没有论文"
          emptyAction={{
            label: '添加到此分组',
            onClick: () => setAdding(true),
          }}
          toolbarStart={
            renaming
              ? (
                  <input
                    ref={inputRef}
                    className={`${INLINE_INPUT_CLS} min-w-0 flex-1 [-webkit-app-region:no-drag]`}
                    value={name}
                    autoFocus
                    onChange={e => setName(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault()
                        void commitRename()
                      }
                      else if (e.key === 'Escape') {
                        e.preventDefault()
                        setRenaming(false)
                      }
                    }}
                    onBlur={() => void commitRename()}
                  />
                )
              : (
                  <div className="flex min-w-0 flex-1 items-center gap-2">
                    <span className="min-w-0 truncate text-md font-semibold text-text">
                      {group.name}
                    </span>
                    <span className="flex-none text-sm tabular-nums text-faint">
                      {groupCount}
                    </span>
                  </div>
                )
          }
          toolbarEnd={groupActions}
          showTotal={false}
        />
      </div>

      {adding
        ? (
            <AddMembersPicker groupId={group.id} onClose={() => setAdding(false)} />
          )
        : null}
      {confirmDel
        ? (
            <ConfirmDialog
              title="删除分组？"
              z={OVERLAY_Z.modal}
              onConfirm={() => void confirmDelete()}
              onCancel={() => setConfirmDel(false)}
            >
              <div className="mt-2 break-all text-base text-text">{group.name}</div>
              <div className="mt-2 text-sm leading-relaxed text-muted">
                该分组有
                {' '}
                {groupCount}
                {' '}
                篇论文。删除分组只解除成员关系，这些论文保留在库中。
              </div>
            </ConfirmDialog>
          )
        : null}
    </div>
  )
}
