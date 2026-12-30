/**
 * @description 分组视图：保留分组管理顶栏，成员论文列表复用完整论文列表行为。
 */

import { useApp } from '@renderer/app/hooks/useApp'
import { Badge } from '@renderer/components/ui/Badge'
import { Button } from '@renderer/components/ui/Button'
import { Input } from '@renderer/components/ui/Input'
import { ModalPresence } from '@renderer/components/ui/ModalShell'
import ConfirmDialog from '@renderer/components/widget/ConfirmDialog'
import AddMembersPicker from '@renderer/features/groups/components/AddMembersPicker'
import PaperList from '@renderer/features/papers/components/PaperList'
import { cn } from '@renderer/lib/cn'
import { useUiStore } from '@renderer/store/store'
import { GroupView as skin } from '@renderer/themes/parts/groups'
import { OVERLAY_Z } from '@renderer/themes/shared/overlayZ'
import { type Paper } from '@shared/types'
import { Plus, Trash2 } from 'lucide-react'
import { useCallback, useState } from 'react'
import toast from 'react-hot-toast'

function GroupNameInput({ name, onRename }: { name: string, onRename: (name: string) => Promise<string> }) {
  const [saved, setSaved] = useState(name)
  const [draft, setDraft] = useState(name)
  const [saving, setSaving] = useState(false)

  const commit = async (value: string) => {
    const trimmed = value.trim()
    if (!trimmed || trimmed === saved) {
      setDraft(saved)
      return
    }
    setSaving(true)
    setDraft(trimmed)
    try {
      const updated = await onRename(trimmed)
      setSaved(updated)
      setDraft(updated)
    }
    catch (e) {
      setDraft(saved)
      toast.error(String((e as Error)?.message || e))
    }
    finally {
      setSaving(false)
    }
  }

  return (
    <Input
      size="prop"
      aria-label="分组名称"
      className={cn('field-sizing-content w-auto min-w-0 [-webkit-app-region:no-drag]', skin.Input)}
      value={draft}
      disabled={saving}
      onChange={e => setDraft(e.target.value)}
      onBlur={e => void commit(e.currentTarget.value)}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing || (e.key !== 'Enter' && e.key !== 'Escape'))
          return
        e.preventDefault()
        e.stopPropagation()
        if (e.key === 'Escape')
          e.currentTarget.value = saved
        e.currentTarget.blur()
      }}
    />
  )
}

export default function GroupView() {
  const activeGroupId = useUiStore(state => state.activeGroupId)
  const { groups, groupCounts, clearPaperRows, renameGroup, deleteGroup, removeFromGroup } = useApp()
  const group = groups.find(g => g.id === activeGroupId) ?? null
  const groupCount = group
    ? (groupCounts[group.id] ?? 0)
    : 0

  const [confirmDel, setConfirmDel] = useState(false)
  const [adding, setAdding] = useState(false)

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
    <div className={cn('flex flex-none items-center [-webkit-app-region:no-drag]', skin.container)}>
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
      <div className={cn('absolute inset-0 flex items-center justify-center', skin.panel)}>
        <span className={skin.hint}>分组不存在或已被删除</span>
      </div>
    )
  }

  return (
    <div className={cn('absolute inset-0 flex flex-col overflow-hidden', skin.panel)}>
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
          toolbarStart={(
            <div className="flex min-w-0 flex-1 items-center">
              <GroupNameInput
                key={group.name}
                name={group.name}
                onRename={async name => (await renameGroup(group.id, name)).name}
              />
              <Badge variant="secondary" className={skin.Badge}>
                {groupCount}
              </Badge>
            </div>
          )}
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
                <div className={cn('break-all', skin.container2)}>{group.name}</div>
                <div className={skin.secondary}>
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
