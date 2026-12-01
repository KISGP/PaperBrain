import { Search, X } from 'lucide-react'
// 组内「添加到此分组」弹层：全库候选（排除现有成员）搜索 + 勾选，确认批量进组；空分组靠它填充。
import { useEffect, useMemo, useRef, useState } from 'react'
import toast from 'react-hot-toast'
import { useApp } from '@/app/hooks/useApp'
import { Button } from '@/components/ui/Button'
import Checkbox from '@/components/ui/Checkbox'
import ModalShell from '@/components/ui/ModalShell'
import { usePaperWindow } from '@/features/papers/hooks/usePaperWindow'
import { OVERLAY_Z } from '@/styles/overlayZ'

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
  const { total, paperAt } = win

  /** 候选行（骨架行占位，保持滚动位置与补页区间一致） */
  const candidates = useMemo(() => {
    const out: Array<{ key: string, paper: ReturnType<typeof paperAt> }> = []
    for (let i = 0; i < total; i++) {
      out.push({
        key: `i${i}`,
        paper: paperAt(i),
      })
    }
    return out
  }, [total, paperAt])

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
      panelClassName="flex w-[26.25rem] flex-col p-4"
    >
      <div className="flex items-center justify-between">
        <div className="text-md font-semibold text-text">添加到此分组</div>
        <Button
          variant="ghost"
          type="button"
          className="cursor-pointer rounded border-0 bg-transparent p-1 text-muted hover:bg-hover hover:text-text"
          aria-label="关闭"
          onClick={onClose}
        >
          <X size={14} />
        </Button>
      </div>

      <div className="relative mt-3">
        <Search
          size={13}
          className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-faint"
        />
        <input
          className="w-full rounded border border-chipborder bg-win py-1.5 pl-7 pr-2 text-sm text-text outline-none focus:border-accent"
          placeholder="搜索题名 / 作者…"
          value={q}
          autoFocus
          onChange={e => setQ(e.target.value)}
        />
      </div>

      <div
        ref={scrollRef}
        className="mt-2 max-h-75 min-h-15 overflow-y-auto"
        onScroll={(e) => {
          const el = e.currentTarget
          const first = Math.floor(el.scrollTop / CANDIDATE_ROW_PX)
          const last = Math.ceil((el.scrollTop + el.clientHeight) / CANDIDATE_ROW_PX)
          win.ensureRange(first, last)
        }}
      >
        {win.total === 0
          ? (
              <div className="px-1 py-3 text-sm text-faint">
                {win.loading
                  ? '正在加载…'
                  : text ? '没有匹配的论文' : '没有可添加的论文'}
              </div>
            )
          : (
              candidates.map(({ key, paper }) =>
                paper
                  ? (
                      <label
                        key={key}
                        className="flex cursor-pointer select-none items-center gap-2 rounded px-1 py-1.5 text-base text-text hover:bg-hover"
                      >
                        <Checkbox checked={picked.has(paper.id)} onChange={() => togglePick(paper.id)} />
                        <span className="min-w-0 flex-1 truncate" title={paper.title}>
                          {paper.title}
                        </span>
                        <span className="flex-none tabular-nums text-xs text-faint">
                          {paper.year || ''}
                        </span>
                      </label>
                    )
                  : (
                      <div key={key} aria-hidden className="px-1 py-1.5">
                        <div
                          className="animate-pulse rounded bg-chipbg/60"
                          style={{ height: CANDIDATE_ROW_PX - 12 }}
                        />
                      </div>
                    ),
              )
            )}
      </div>

      <div className="mt-3 flex items-center justify-between">
        <span className="text-sm text-faint">
          已选
          {picked.size}
          {' '}
          篇
        </span>
        <div className="flex gap-2">
          <Button
            variant="ghost"
            type="button"
            className="cursor-pointer rounded-md border-0 bg-transparent px-2 py-1 text-sm text-muted hover:text-text"
            onClick={onClose}
          >
            取消
          </Button>
          <Button
            variant="outline"
            type="button"
            className="cursor-pointer rounded-md border border-chipborder bg-panel px-3 py-1 text-sm text-accent hover:bg-hover disabled:cursor-default disabled:opacity-50"
            disabled={picked.size === 0 || busy}
            onClick={() => void confirm()}
          >
            添加
            {picked.size > 0
              ? `（${picked.size}）`
              : ''}
          </Button>
        </div>
      </div>
    </ModalShell>
  )
}
