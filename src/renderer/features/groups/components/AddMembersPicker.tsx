/**
 * @description 组内「添加到此分组」弹层：全库候选（排除现有成员）搜索 + 勾选，确认批量进组；空分组靠它填充。
 */

import { useApp } from '@renderer/app/hooks/useApp'
import { Button } from '@renderer/components/ui/Button'
import Checkbox from '@renderer/components/ui/Checkbox'
import ModalShell from '@renderer/components/ui/ModalShell'
import ScrollPane from '@renderer/components/ui/ScrollPane'
import { SearchField } from '@renderer/components/ui/SearchField'
import { DialogFooter } from '@renderer/components/widget/DialogFooter'
import { usePaperWindow } from '@renderer/features/papers/hooks/usePaperWindow'
import { cn } from '@renderer/lib/cn'
import { AddMembersPicker as skin } from '@renderer/themes/parts/groups'
import { OVERLAY_Z } from '@renderer/themes/shared/overlayZ'
import { X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import toast from 'react-hot-toast'

/**
 * @description 候选行估算高度（px）：滚动时按它换算需补请求的区段。
 */
const CANDIDATE_ROW_PX = 30

export default function AddMembersPicker({
  groupId,
  onClose,
}: {
  groupId: string
  onClose: () => void
}) {
  const { addToGroup } = useApp()
  const [q, setQ] = useState('')
  /** 搜索词防抖值（每次按键都打一次主进程查询没有必要） */
  const [text, setText] = useState('')
  const [picked, setPicked] = useState<Set<string>>(() => new Set())
  const [busy, setBusy] = useState(false)
  const scrollRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    const t = setTimeout(() => setText(q.trim()), 200)
    return () => clearTimeout(t)
  }, [q])

  const win = usePaperWindow({
    sort: null,
    dir: 'asc',
    filter: { excludeGroupId: groupId, text: text || null },
  })
  const { total, paperAt, queryKey, ensureRange } = win

  /** 候选行（骨架行占位，保持滚动位置与补页区间一致） */
  const [scroll, setScroll] = useState({ key: queryKey, offset: 0 })
  const offset = scroll.key === queryKey
    ? scroll.offset
    : 0
  useEffect(() => {
    if (scrollRef.current)
      scrollRef.current.scrollTop = 0
    ensureRange(0, 20)
  }, [queryKey, ensureRange])
  const start = Math.max(0, Math.min(offset, total - 12) - 4)
  const end = Math.min(total, start + 24)

  /** 勾/取消一篇候选（不提交，确认时批量进组） */
  const togglePick = (id: string): void => {
    setPicked((prev) => {
      const next = new Set(prev)
      if (next.has(id))
        next.delete(id)
      else next.add(id)
      return next
    })
  }

  /** 批量进组并关闭；空选集直接关闭 */
  const confirm = async (): Promise<void> => {
    if (picked.size === 0) {
      onClose()
      return
    }
    setBusy(true)
    try {
      await addToGroup(groupId, [...picked])
      onClose()
    }
    catch (e) {
      toast.error(String((e as Error)?.message || e))
    }
    finally {
      setBusy(false)
    }
  }

  return (
    <ModalShell
      z={OVERLAY_Z.picker}
      onDismiss={onClose}
      dismissOnBackdrop
      ariaLabel="添加到此分组"
      panelClassName={`flex w-[26.25rem] flex-col ${skin.ModalShell}`}
    >
      <div className="flex items-center justify-between">
        <div className={skin.heading}>添加到此分组</div>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label="关闭"
          onClick={onClose}
        >
          <X />
        </Button>
      </div>

      <SearchField
        className={skin.SearchField}
        placeholder="搜索题名 / 作者…"
        value={q}
        autoFocus
        onChange={e => setQ(e.target.value)}
      />

      <ScrollPane
        viewportRef={scrollRef}
        className={cn('max-h-75 min-h-15', skin.container)}
        onScroll={(e) => {
          const el = e.currentTarget
          const first = Math.floor(el.scrollTop / CANDIDATE_ROW_PX)
          const last = Math.ceil((el.scrollTop + el.clientHeight) / CANDIDATE_ROW_PX)
          setScroll({ key: queryKey, offset: first })
          win.ensureRange(first, last)
        }}
      >
        {win.total === 0
          ? (
              <div className={skin.hint}>
                {win.loading
                  ? '正在加载…'
                  : text ? '没有匹配的论文' : '没有可添加的论文'}
              </div>
            )
          : (
              <div style={{ paddingTop: start * CANDIDATE_ROW_PX, paddingBottom: (total - end) * CANDIDATE_ROW_PX }}>
                {Array.from({ length: end - start }, (_, i) => {
                  const key = start + i
                  const paper = paperAt(key)
                  return paper
                    ? (
                        <label
                          key={key}
                          style={{ height: CANDIDATE_ROW_PX }}
                          className={cn('flex cursor-pointer items-center select-none', skin.label)}
                        >
                          <Checkbox checked={picked.has(paper.id)} onChange={() => togglePick(paper.id)} />
                          <span className={cn('min-w-0 flex-1', skin.label2)} title={paper.title}>
                            {paper.title}
                          </span>
                          <span className={cn('flex-none', skin.hint2)}>
                            {paper.year || ''}
                          </span>
                        </label>
                      )
                    : (
                        <div key={key} aria-hidden className={skin.container2}>
                          <div
                            className={skin.divAnimatePulse}
                            style={{ height: CANDIDATE_ROW_PX - 12 }}
                          />
                        </div>
                      )
                })}
              </div>
            )}
      </ScrollPane>

      <DialogFooter
        className={skin.DialogFooter}
        cancel={{ label: '取消', onClick: onClose }}
        confirm={{
          label: picked.size > 0
            ? `添加（${picked.size}）`
            : '添加',
          disabled: picked.size === 0 || busy,
          onClick: () => void confirm(),
        }}
      >
        <span className={skin.hint3}>
          已选
          {picked.size}
          {' '}
          篇
        </span>
      </DialogFooter>
    </ModalShell>
  )
}
