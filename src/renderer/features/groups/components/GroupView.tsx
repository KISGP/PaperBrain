/**
 * @description 分组视图：保留分组管理顶栏，成员论文列表复用完整论文列表行为。
 */

import { useApp } from '@renderer/app/hooks/useApp'
import { Button } from '@renderer/components/ui/Button'
import { Input } from '@renderer/components/ui/Input'
import { ModalPresence } from '@renderer/components/ui/ModalShell'
import ConfirmDialog from '@renderer/components/widget/ConfirmDialog'
import AddMembersPicker from '@renderer/features/groups/components/AddMembersPicker'
import PaperList from '@renderer/features/papers/components/PaperList'
import { useUiStore } from '@renderer/store/store'
import { OVERLAY_Z } from '@renderer/styles/overlayZ'
import { type Paper } from '@shared/types'
import { Pencil, Plus, Trash2 } from 'lucide-react'
import { useCallback, useRef, useState } from 'react'
import toast from 'react-hot-toast'

export default function GroupView() {
  const activeGroupId = useUiStore(state => state.activeGroupId)
  const { groups, groupCounts, clearPaperRows, renameGroup, deleteGroup, removeFromGroup } = useApp()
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
        type="button"
        variant="ghost"
        size="icon-sm"
        title="添加到此分组"
        aria-label="添加到此分组"
        onClick={() => setAdding(true)}
      >
        <Plus />
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        title="重命名"
        aria-label="重命名"
        onClick={startRename}
      >
        <Pencil />
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        title="删除分组"
        aria-label="删除分组"
        onClick={() => setConfirmDel(true)}
      >
        <Trash2 />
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
                  <Input
                    ref={inputRef}
                    size="inline"
                    className="min-w-0 flex-1 [-webkit-app-region:no-drag]"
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
                    <span className="flex-none text-sm text-faint tabular-nums">
                      {groupCount}
                    </span>
                  </div>
                )
          }
          toolbarEnd={groupActions}
          showTotal={false}
        />
      </div>

      <ModalPresence>
        {adding
          ? (
              <AddMembersPicker key={group.id} groupId={group.id} onClose={() => setAdding(false)} />
            )
          : null}
      </ModalPresence>
      <ModalPresence>
        {confirmDel
          ? (
              <ConfirmDialog
                title="删除分组？"
                z={OVERLAY_Z.modal}
                onConfirm={() => void confirmDelete()}
                onCancel={() => setConfirmDel(false)}
              >
                <div className="mt-2 text-base break-all text-text">{group.name}</div>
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
      </ModalPresence>
    </div>
  )
}
