import { useApp } from '@renderer/app/hooks/useApp'
import { Button } from '@renderer/components/ui/Button'
import { Chip } from '@renderer/components/ui/Chip'
import { Input } from '@renderer/components/ui/Input'
import ModalShell, { ModalPresence } from '@renderer/components/ui/ModalShell'
import ScrollPane from '@renderer/components/ui/ScrollPane'
import ConfirmDialog from '@renderer/components/widget/ConfirmDialog'
import { DialogFooter } from '@renderer/components/widget/DialogFooter'
import { buildTagRows, ensureTagChain, resolveTagPath } from '@renderer/features/papers/lib/tagPicker'
import VenueTags from '@renderer/features/tags/components/VenueTags'
import { cn } from '@renderer/lib/cn'
import { OVERLAY_Z } from '@renderer/styles/overlayZ'
import { buildTagIndex, tagPathIn } from '@shared/lib/paperOrder'
import { effectiveTagColor, isHexColor, TAG_COLOR_SWATCHES, tagChipFace } from '@shared/lib/tagColor'
import { type Tag, type Venue } from '@shared/types'
import Sketch from '@uiw/react-color-sketch'
import { Check, Contrast, ExternalLink, FolderInput, ListChecks, MousePointerClick, Pipette, Plus, Trash2, X } from 'lucide-react'
import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react'
import toast from 'react-hot-toast'

function ChipBatch({ active, children }: { active: boolean, children: () => ReactNode }) {
  const hostRef = useRef<HTMLDivElement>(null)
  const [visible, setVisible] = useState(false)
  const [focused, setFocused] = useState(false)
  const heightRef = useRef(320)
  useEffect(() => {
    const host = hostRef.current
    if (!host)
      return
    const observer = new IntersectionObserver(([entry]) => {
      if (host.childElementCount && entry.boundingClientRect.height)
        heightRef.current = entry.boundingClientRect.height
      setVisible(entry.isIntersecting)
    }, { rootMargin: '600px' })
    observer.observe(host)
    return () => observer.disconnect()
  }, [])
  const mount = active || visible || focused
  return (
    <div
      ref={hostRef}
      className="flex w-full flex-wrap items-center gap-2"
      onFocusCapture={() => setFocused(true)}
      onBlurCapture={() => setFocused(false)}
      style={mount
        ? undefined
        : { height: heightRef.current }}
    >
      {mount && children()}
    </div>
  )
}

function chipBatches<T>(rows: T[], active: string | null, id: (row: T) => string, render: (row: T, index: number) => ReactNode) {
  if (rows.length <= 128)
    return rows.map(render)
  return Array.from({
    length: Math.ceil(rows.length / 64),
  }, (_, i) => {
    const start = i * 64
    const slice = rows.slice(start, start + 64)
    return (
      <ChipBatch key={id(slice[0])} active={Boolean(active && slice.some(row => id(row) === active))}>
        {() => slice.map((row, index) => render(row, start + index))}
      </ChipBatch>
    )
  })
}

/**
 * @description 标签改名目标解析结果：与主进程 renameTag 的路径语义一一对应，供对话框实时提示与按钮门控。
 */
type RenameResolution
  = | { kind: 'same' }
    | { kind: 'invalid', msg: string }
    | { kind: 'rename' }
    | { kind: 'merge', twin: Tag, cross: boolean }
    | { kind: 'move-rename', parentPath: string, leaf: string }

/**
 * @description 主进程错误转人话文案：主进程业务错误已是中文，透传；其余（技术串）换通用兜底。
 */
function errMsg(e: unknown, fallback: string): string {
  const msg = String((e as Error)?.message || e)
  return /[\u4E00-\u9FA5]/.test(msg)
    ? msg
    : fallback
}

/**
 * @description 库管理页：期刊/会议与标签两区块的胶囊墙管理。
 */
export default function LibraryManagePage() {
  const { venues, tags, tagCounts, tagDirectCounts, deleteTag, addVenue, reload } = useApp()
  const [venueFilter, setVenueFilter] = useState('')
  const [tagFilter, setTagFilter] = useState('')
  const [editingVenue, setEditingVenue] = useState<Venue | null>(null)
  const [editingTag, setEditingTag] = useState<Tag | null>(null)
  const [venueDraft, setVenueDraft] = useState('')
  const [tagDraft, setTagDraft] = useState('')
  const [adding, setAdding] = useState(false)
  const [venueAdding, setVenueAdding] = useState(false)
  const [creating, setCreating] = useState(false)
  const [batch, setBatch] = useState(false)
  const [tagSel, setTagSel] = useState<Set<string>>(() => new Set())
  const [deleting, setDeleting] = useState<{ ids: string[], count: number } | null>(null)
  const [deletingBusy, setDeletingBusy] = useState(false)
  const [venueBatch, setVenueBatch] = useState(false)
  const [venueSel, setVenueSel] = useState<Set<string>>(() => new Set())
  const [venueMergeOpen, setVenueMergeOpen] = useState(false)
  const [venueDelConfirm, setVenueDelConfirm] = useState(false)
  const [venueActBusy, setVenueActBusy] = useState(false)
  const [batchProgress, setBatchProgress] = useState('')
  const [tagBatchAction, setTagBatchAction] = useState<BatchInputKind | null>(null)
  const [tagActBusy, setTagActBusy] = useState(false)
  const [flashId, setFlashId] = useState<string | null>(null)
  const [batchExitAsk, setBatchExitAsk] = useState<'tag' | 'venue' | null>(null)
  /** Shift 范围选的锚点（tagRows 下标） */
  const anchorRef = useRef<number | null>(null)

  /** 批量模式下勾选的标签（过滤掉已被改名/并入等操作淘汰的陈旧 id） */
  const chosenTags = useMemo(() => tags.filter(t => tagSel.has(t.id)), [tags, tagSel])
  /** 批量模式下勾选的出处（同样过滤陈旧 id） */
  const chosenVenues = useMemo(() => venues.filter(v => venueSel.has(v.id)), [venues, venueSel])

  const sortedVenues = useMemo(() => [...venues].sort((a, b) =>
    (b.count ?? 0) - (a.count ?? 0) || a.name.localeCompare(b.name)), [venues])
  const venueRows = useMemo(() => {
    const key = venueFilter.trim().toLowerCase()
    return key
      ? sortedVenues.filter(v => v.name.toLowerCase().includes(key))
      : sortedVenues
  }, [sortedVenues, venueFilter])

  const all = useMemo(() => buildTagRows(tags), [tags])
  const tagRows = useMemo(() => {
    const key = tagFilter.trim().toLowerCase()
    return key
      ? all.filter(r => r.path.toLowerCase().includes(key))
      : all
  }, [all, tagFilter])

  /** 标签索引（胶囊取有效色与路径解析共用） */
  const tagIndex = useMemo(() => buildTagIndex(tags), [tags])

  /** 标签 id → 完整路径（对话框提示用） */
  const pathById = useMemo(() => new Map(tags.map(t => [
    t.id,
    tagPathIn(tagIndex, t.id),
  ] as const)), [tagIndex, tags])

  /** 全部标签完整路径（批量目标联想用） */
  const tagPathSuggestions = useMemo(() => tagRows.map(r => r.path), [tagRows])

  /** 落点反馈：新建/改名后滚动到对应胶囊并短暂高亮 */
  useEffect(() => {
    if (!flashId)
      return
    const el = document.querySelector(`[data-chip-id="${flashId}"]`)
    el?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
    const timer = setTimeout(setFlashId, 1600, null)
    return () => clearTimeout(timer)
  }, [flashId])

  /** 批量模式下 Ctrl/Cmd+A 全选当前筛选结果（输入框内不劫持；标签批量优先于出处批量） */
  useEffect(() => {
    if (!batch && !venueBatch)
      return
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey && e.key.toLowerCase() === 'a'))
        return
      const el = document.activeElement
      if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA'))
        return
      e.preventDefault()
      if (batch)
        setTagSel(new Set(tagRows.map(r => r.tag.id)))
      else
        setVenueSel(new Set(venueRows.map(r => r.id)))
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [batch, venueBatch, tagRows, venueRows])

  /** 筛选词变化使 Shift 范围选锚点失效 */
  useEffect(() => {
    anchorRef.current = null
  }, [tagFilter, batch])

  const createTag = async (raw: string) => {
    if (!raw)
      return
    // 预判链上各段是否已存在（与 addTag 折大小写幂等规则一致），全部已存在时如实反馈
    const segs = raw.split('/').map(s => s.trim()).filter(Boolean)
    let parent: string | null = null
    let allExisted = segs.length > 0
    for (const seg of segs) {
      const hit = tags.find(t => t.name.toLowerCase() === seg.toLowerCase() && (t.parentId ?? null) === parent)
      if (!hit) {
        allExisted = false
        break
      }
      parent = hit.id
    }
    setCreating(true)
    try {
      const leaf = await ensureTagChain(raw)
      if (leaf) {
        if (allExisted) {
          toast.success('标签已存在，未新建')
        }
        else {
          toast.success('已新建')
          setFlashId(leaf.id)
        }
        setTagDraft('')
      }
    }
    catch (e) {
      toast.error(errMsg(e, '新建失败，请重试'))
    }
    finally {
      setCreating(false)
    }
  }

  /** 出处原地新建提交：已存在如实反馈并收起编辑 */
  const commitVenueNew = async () => {
    const raw = venueDraft.trim()
    if (!raw || creating)
      return
    const existed = venues.some(v => v.name.toLowerCase() === raw.toLowerCase())
    setCreating(true)
    try {
      const r = await addVenue(raw)
      toast.success(existed
        ? `出处「${r.name}」已存在，未新建`
        : `已新建「${r.name}」`)
      if (!existed)
        setFlashId(r.id)
      setVenueDraft('')
      setVenueAdding(false)
    }
    catch (e) {
      toast.error(errMsg(e, '新建失败，请重试'))
    }
    finally {
      setCreating(false)
    }
  }

  /** 原地新建提交：成功/已存在都收起行内编辑 */
  const commitNewTag = async () => {
    const raw = tagDraft.trim()
    if (!raw || creating)
      return
    setCreating(true)
    try {
      await createTag(raw)
      setTagDraft('')
      setAdding(false)
    }
    finally {
      setCreating(false)
    }
  }

  const toggleVenueChip = (id: string) => {
    setVenueSel((current) => {
      const next = new Set(current)
      if (next.has(id))
        next.delete(id)
      else next.add(id)
      return next
    })
  }

  const switchVenueBatch = () => {
    if (venueBatch && chosenVenues.length > 0) {
      setBatchExitAsk('venue')
      return
    }
    setVenueBatch(b => !b)
    setVenueSel(new Set())
  }

  /** 批量并入出处：统一为目标名称（已有同名出处则并入，否则首个改名其余并入）。循环走裸 IPC，结束后一次性刷新（逐条走门面会 N× 全量重取） */
  const venueBatchMerge = async (targetName: string) => {
    const total = chosenVenues.length
    setVenueActBusy(true)
    let ok = 0
    let failed = 0
    let lastErr = ''
    try {
      for (const [i, v] of chosenVenues.entries()) {
        setBatchProgress(`正在处理 ${i + 1}/${total}…`)
        try {
          await window.api.renameVenue(v.id, targetName)
          ok += 1
        }
        catch (e) {
          failed += 1
          lastErr = errMsg(e, '处理失败')
        }
      }
    }
    finally {
      setVenueActBusy(false)
      setBatchProgress('')
      reload()
    }
    if (ok > 0) {
      toast.success(`已将 ${ok} 个出处统一为「${targetName}」${failed > 0
        ? `，${failed} 个失败`
        : ''}`)
    }
    else {
      toast.error(lastErr || '没有可并入的出处')
    }
    setVenueMergeOpen(false)
    setVenueSel(new Set())
  }

  /** 批量删除出处：仍被引用的逐条跳过。循环走裸 IPC，结束后一次性刷新 */
  const venueBatchDelete = async () => {
    setVenueActBusy(true)
    let ok = 0
    let skipped = 0
    try {
      for (const v of chosenVenues) {
        try {
          await window.api.deleteVenue(v.id)
          ok += 1
        }
        catch {
          skipped += 1
        }
      }
    }
    finally {
      setVenueActBusy(false)
      reload()
    }
    toast.success(`已删除 ${ok} 个出处${skipped > 0
      ? `，${skipped} 个仍被引用跳过`
      : ''}`)
    setVenueDelConfirm(false)
    setVenueSel(new Set())
  }

  const toggleTagChip = (id: string, index: number, shiftKey: boolean) => {
    setTagSel((current) => {
      const next = new Set(current)
      if (shiftKey && anchorRef.current !== null) {
        const lo = Math.min(anchorRef.current, index)
        const hi = Math.max(anchorRef.current, index)
        for (let i = lo; i <= hi; i++) {
          const row = tagRows[i]
          if (row)
            next.add(row.tag.id)
        }
      }
      else {
        if (next.has(id))
          next.delete(id)
        else next.add(id)
      }
      return next
    })
    anchorRef.current = index
  }

  const switchBatch = () => {
    if (batch && chosenTags.length > 0) {
      setBatchExitAsk('tag')
      return
    }
    setBatch(b => !b)
    setTagSel(new Set())
    anchorRef.current = null
  }

  const selectAllFiltered = () => setTagSel(new Set(tagRows.map(r => r.tag.id)))

  const invertFiltered = () => setTagSel((current) => {
    const next = new Set<string>()
    for (const r of tagRows) {
      if (!current.has(r.tag.id))
        next.add(r.tag.id)
    }
    return next
  })

  const requestDeleteSelected = () => {
    const ids = chosenTags.map(t => t.id)
    if (ids.length === 0)
      return
    setDeleting({
      ids,
      count: subtreeTotal(tags, ids),
    })
  }

  const confirmDeleteSelected = async () => {
    if (!deleting || deletingBusy)
      return
    setDeletingBusy(true)
    try {
      const r = await deleteTag(deleting.ids)
      toast.success(`已删除 ${r.removed} 个标签${r.affected > 0
        ? `，${r.affected} 篇论文已更新`
        : ''}`)
      setTagSel(new Set())
      setDeleting(null)
    }
    catch (e) {
      toast.error(errMsg(e, '删除失败，请重试'))
    }
    finally {
      setDeletingBusy(false)
    }
  }

  /** 批量移动/并入标签（统一语义）：输入路径已存在=勾选标签并入它并删除；不存在=自动建链移动到其下（保留各自名称）。目标自身与其祖先链无法并入（会把目标吞进自身子树），计入跳过；循环走裸 IPC，结束后一次性刷新 */
  const tagBatchApply = async (input: string) => {
    if (!tagBatchAction)
      return
    const segs = input.split('/').map(s => s.trim()).filter(Boolean)
    const normalized = segs.join('/')
    if (!normalized) {
      toast.error('目标路径不能为空')
      return
    }
    const target = resolveTagPath(tags, normalized)
    // 合并到已存在标签时：目标自身与其祖先链无法并入（会把目标吞进自身子树），跳过
    const protectedIds = new Set<string>()
    if (target) {
      protectedIds.add(target.id)
      let cursor: string | null = target.parentId ?? null
      while (cursor !== null) {
        protectedIds.add(cursor)
        const parentTag = tags.find(t => t.id === cursor)
        cursor = parentTag?.parentId ?? null
      }
    }
    const moving = !target
    const list = moving
      ? chosenTags
      : chosenTags.filter(t => !protectedIds.has(t.id))
    const skipped = chosenTags.length - list.length
    if (list.length === 0) {
      toast.error(moving
        ? '请先勾选要归类的标签'
        : '所选标签均为目标自身或其祖先，无可并入项')
      return
    }
    if (moving)
      await ensureTagChain(normalized)
    setTagActBusy(true)
    let done = 0
    let merged = 0
    let failed = 0
    let lastErr = ''
    try {
      for (const [i, t] of list.entries()) {
        setBatchProgress(`正在处理 ${i + 1}/${list.length}…`)
        try {
          const r = await window.api.renameTag(t.id, moving
            ? `${normalized}/${t.name}`
            : normalized)
          if (r.merged)
            merged += 1
          else done += 1
        }
        catch (e) {
          failed += 1
          lastErr = errMsg(e, '处理失败')
        }
      }
    }
    finally {
      setTagActBusy(false)
      setBatchProgress('')
      reload()
    }
    const ok = done + merged
    if (ok > 0) {
      toast.success(moving
        ? `已归类 ${done} 个标签${merged > 0
          ? `，${merged} 个并入同名标签`
          : ''}${failed > 0
          ? `，${failed} 个跳过或失败`
          : ''}`
        : `已并入 ${merged} 个标签${skipped > 0
          ? `，${skipped} 个为目标自身或其祖先已跳过`
          : ''}${failed > 0
          ? `，${failed} 个失败`
          : ''}`)
    }
    else {
      toast.error(lastErr || (moving
        ? '没有可归类的标签'
        : '没有可并入的标签'))
    }
    setTagBatchAction(null)
    setTagSel(new Set())
  }

  /** 批量输入框的实时语义提示（按种类解析输入值） */
  const batchLiveHint = (kind: BatchInputKind, value: string): { text: string, danger?: boolean } => {
    if (kind === 'venue-merge') {
      const hit = venues.find(v => v.name.toLowerCase() === value.toLowerCase())
      return hit
        ? { text: `已存在同名出处（${hit.count ?? 0} 篇）：所选将并入该名称。` }
        : { text: '将统一为新名称：首个改名、其余并入。' }
    }
    if (kind === 'tag-move') {
      const hit = resolveTagPath(tags, value)
      return hit
        ? { text: `「${tagPathIn(buildTagIndex(tags), hit.id)}」（${tagDirectCounts[hit.id] ?? 0} 篇）已存在：勾选的标签将归入它并删除。` }
        : { text: `将把勾选的 ${chosenTags.length} 个标签归类到该路径下（自动创建缺失层级，保留各自名称）。` }
    }
    const hit = resolveTagPath(tags, value)
    return hit
      ? { text: `将并入「${tagPathIn(buildTagIndex(tags), hit.id)}」（${tagDirectCounts[hit.id] ?? 0} 篇）。` }
      : { text: '目标标签不存在。', danger: true }
  }

  return (
    <div className="absolute inset-0 flex flex-col overflow-hidden bg-panel">
      {/* 顶栏：标题条带（视图切换全走 rail）；与 TagView 同款 */}
      <div
        className="relative z-40 flex h-11 flex-none items-center gap-3 border-b border-chipborder bg-panel pr-titlebar-reserve pl-pane-label"
      >
        <span className="text-md font-semibold text-text">库管理</span>
      </div>

      <ScrollPane className="min-h-0 flex-1">
        <div className="px-5 pb-4">
          {/* 出处区块 */}
          <section>
            <div className="sticky top-0 z-10 -mx-5 flex items-center gap-2 bg-panel px-5 py-2">
              <h2 className="text-md font-semibold text-text">出处（期刊/会议）</h2>
              {venueFilter.trim()
                ? (
                    <span className="flex-none text-sm text-faint">
                      {venueRows.length}
                      {' '}
                      /
                      {' '}
                      {venues.length}
                    </span>
                  )
                : null}
              <div className="min-w-4 flex-1" />
              {venueBatch && chosenVenues.length > 0
                ? (
                    <>
                      <Button
                        variant="ghost"
                        type="button"
                        onClick={() => setVenueMergeOpen(true)}
                      >
                        <FolderInput strokeWidth={1.75} />
                        并入
                      </Button>
                      <Button
                        variant="ghost"
                        type="button"
                        className="text-danger-text hover:text-danger-text"
                        onClick={() => setVenueDelConfirm(true)}
                      >
                        <Trash2 strokeWidth={1.75} />
                        {`删除所选（${chosenVenues.length}）`}
                      </Button>
                    </>
                  )
                : null}
              <Button
                variant="ghost"
                type="button"
                className={cn(venueBatch && 'border border-accent-line bg-selected')}
                onClick={switchVenueBatch}
              >
                <MousePointerClick strokeWidth={1.75} />
                {venueBatch ? '退出批量' : '批量选择'}
              </Button>
              <Input
                value={venueFilter}
                onChange={e => setVenueFilter(e.target.value)}
                aria-label="筛选出处"
                spellCheck={false}
                placeholder="筛选出处…"
                className="w-56 text-sm"
              />
            </div>
            <div className="mt-2.5 flex flex-wrap items-center gap-2">
              {venueRows.length === 0
                ? (
                    <div className="py-4 text-sm text-faint">
                      {venues.length === 0
                        ? '库内还没有出处'
                        : '无匹配出处'}
                    </div>
                  )
                : chipBatches(venueRows, flashId, v => v.id, (v) => {
                    const picked = venueBatch && venueSel.has(v.id)
                    return (
                      <Chip
                        key={v.id}
                        data-chip-id={v.id}
                        title={`${v.count ?? 0} 篇 · ${v.name}`}
                        selected={picked}
                        dimmed={venueBatch && !picked}
                        aria-pressed={venueBatch
                          ? picked
                          : undefined}
                        className={cn('max-w-88', flashId === v.id && 'ring-2 ring-accent-line')}
                        onClick={() => (venueBatch
                          ? toggleVenueChip(v.id)
                          : setEditingVenue(v))}
                      >
                        <span className="min-w-0 truncate">
                          {v.name}
                          <span className="ml-1.5 text-xs text-faint">
                            {(v.count ?? 0).toString()}
                          </span>
                        </span>
                      </Chip>
                    )
                  })}
              {/* 墙尾「+ 新建出处」胶囊：点击原地变输入框，Enter/失焦提交、Esc 取消，不经弹窗 */}
              {!venueBatch && (venueAdding
                ? (
                    <Input
                      size="inline"
                      value={venueDraft}
                      onChange={e => setVenueDraft(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter')
                          void commitVenueNew()
                        if (e.key === 'Escape') {
                          setVenueAdding(false)
                          setVenueDraft('')
                        }
                      }}
                      onBlur={() => {
                        if (creating)
                          return
                        if (venueDraft.trim())
                          void commitVenueNew()
                        else setVenueAdding(false)
                      }}
                      autoFocus
                      aria-label="新建出处"
                      spellCheck={false}
                      placeholder="新出处名"
                      className="h-pane-label w-44 rounded-full border-accent-line px-3 py-0 text-sm"
                    />
                  )
                : (
                    <Chip className="gap-1" onClick={() => setVenueAdding(true)}>
                      <Plus />
                      新建出处
                    </Chip>
                  ))}
            </div>
          </section>

          {/* 标签区块 */}
          <section className="mt-8">
            <div className="sticky top-0 z-10 -mx-5 flex items-center gap-2 bg-panel px-5 py-2">
              <h2 className="text-md font-semibold text-text">标签</h2>
              {tagFilter.trim()
                ? (
                    <span className="flex-none text-sm text-faint">
                      {tagRows.length}
                      {' '}
                      /
                      {' '}
                      {tags.length}
                    </span>
                  )
                : null}
              <div className="min-w-4 flex-1" />
              {batch
                ? (
                    <>
                      <Button variant="ghost" type="button" onClick={selectAllFiltered}>
                        <ListChecks strokeWidth={1.75} />
                        全选
                      </Button>
                      <Button variant="ghost" type="button" onClick={invertFiltered}>
                        <Contrast strokeWidth={1.75} />
                        反选
                      </Button>
                    </>
                  )
                : null}
              {batch && chosenTags.length > 0
                ? (
                    <>
                      <Button
                        variant="ghost"
                        type="button"
                        onClick={() => setTagBatchAction('tag-move')}
                      >
                        <FolderInput strokeWidth={1.75} />
                        归类
                      </Button>
                      <Button
                        variant="ghost"
                        type="button"
                        className="text-danger-text hover:text-danger-text"
                        onClick={requestDeleteSelected}
                      >
                        <Trash2 strokeWidth={1.75} />
                        {`删除所选（${chosenTags.length}）`}
                      </Button>
                    </>
                  )
                : null}
              <Button
                variant="ghost"
                type="button"
                className={cn(batch && 'border border-accent-line bg-selected')}
                onClick={switchBatch}
              >
                <MousePointerClick strokeWidth={1.75} />
                {batch ? '退出批量' : '批量选择'}
              </Button>
              <Input
                value={tagFilter}
                onChange={e => setTagFilter(e.target.value)}
                aria-label="筛选标签"
                spellCheck={false}
                placeholder="筛选标签…"
                className="w-56 text-sm"
              />
            </div>
            <div className="mt-2.5 flex flex-wrap items-center gap-2">
              {tagRows.length === 0
                ? (
                    <div className="py-4 text-sm text-faint">
                      {tags.length === 0
                        ? '库内还没有标签'
                        : '无匹配标签'}
                    </div>
                  )
                : chipBatches(tagRows, flashId, r => r.tag.id, (r, index) => {
                    const picked = batch && tagSel.has(r.tag.id)
                    const count = tagCounts[r.tag.id] ?? 0
                    // 未进批量选中态的胶囊带标签色淡彩底；批量选中恢复标准选中样式（accent 描边+选中底）
                    const face = picked
                      ? undefined
                      : tagChipFace(effectiveTagColor(r.tag, tagIndex))
                    return (
                      <Chip
                        key={r.tag.id}
                        data-chip-id={r.tag.id}
                        title={`${count} 篇 · ${r.path}`}
                        selected={picked}
                        dimmed={batch && !picked}
                        aria-pressed={batch
                          ? picked
                          : undefined}
                        style={face}
                        className={cn(
                          'max-w-88',
                          !picked && 'border-transparent',
                          flashId === r.tag.id && 'ring-2 ring-accent-line',
                        )}
                        onClick={e => (batch
                          ? toggleTagChip(r.tag.id, index, e.shiftKey)
                          : setEditingTag(r.tag))}
                      >
                        <span className="min-w-0 truncate">
                          {r.path}
                          <span className="ml-1.5 text-xs text-faint">
                            {count}
                          </span>
                        </span>
                      </Chip>
                    )
                  })}
              {/* 墙尾「+ 新建」胶囊：点击原地变输入框，Enter/失焦提交、Esc 取消，不经弹窗 */}
              {!batch && (adding
                ? (
                    <Input
                      size="inline"
                      value={tagDraft}
                      onChange={e => setTagDraft(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter')
                          void commitNewTag()
                        if (e.key === 'Escape') {
                          setAdding(false)
                          setTagDraft('')
                        }
                      }}
                      onBlur={() => {
                        if (creating)
                          return
                        if (tagDraft.trim())
                          void commitNewTag()
                        else setAdding(false)
                      }}
                      autoFocus
                      aria-label="新建标签"
                      spellCheck={false}
                      placeholder="新标签名，支持 a/b"
                      className="h-pane-label w-44 rounded-full border-accent-line px-3 py-0 text-sm"
                    />
                  )
                : (
                    <Chip className="gap-1" onClick={() => setAdding(true)}>
                      <Plus />
                      新建标签
                    </Chip>
                  ))}
            </div>
          </section>
        </div>
      </ScrollPane>

      <ModalPresence>
        {editingVenue
          ? (
              <VenueManageDialog key={editingVenue.id} venue={editingVenue} onClose={() => setEditingVenue(null)} />
            )
          : null}
      </ModalPresence>
      <ModalPresence>
        {editingTag
          ? (
              <TagManageDialog
                key={editingTag.id}
                tag={editingTag}
                pathById={pathById}
                onClose={() => setEditingTag(null)}
                onSaved={(id) => {
                  if (tags.some(t => t.id === id))
                    setFlashId(id)
                }}
              />
            )
          : null}
      </ModalPresence>
      <ModalPresence>
        {deleting
          ? (
              <ConfirmDialog
                title={deleting.count === deleting.ids.length
                  ? `删除 ${deleting.count} 个标签？`
                  : `删除 ${deleting.ids.length} 个标签（含子标签共 ${deleting.count} 个）？`}
                busy={deletingBusy}
                onConfirm={() => void confirmDeleteSelected()}
                onCancel={() => setDeleting(null)}
              >
                <div className="mt-2 text-sm leading-relaxed text-muted">
                  引用这些标签的论文将移除它们，论文本身不受影响；操作不可恢复。
                </div>
              </ConfirmDialog>
            )
          : null}
      </ModalPresence>
      <ModalPresence>
        {venueMergeOpen
          ? (
              <BatchInputDialog
                kind="venue-merge"
                count={chosenVenues.length}
                busy={venueActBusy}
                progressText={batchProgress}
                suggestions={venues.map(v => v.name)}
                liveHint={value => batchLiveHint('venue-merge', value)}
                onClose={() => setVenueMergeOpen(false)}
                onSubmit={value => void venueBatchMerge(value)}
              />
            )
          : null}
      </ModalPresence>
      <ModalPresence>
        {venueDelConfirm
          ? (
              <ConfirmDialog
                title={`删除所选 ${chosenVenues.length} 个出处？`}
                busy={venueActBusy}
                onConfirm={() => void venueBatchDelete()}
                onCancel={() => setVenueDelConfirm(false)}
              >
                <div className="mt-2 text-sm leading-relaxed text-muted">
                  只删除没有被论文引用的出处，仍被引用的将跳过；删除后不可恢复。
                </div>
              </ConfirmDialog>
            )
          : null}
      </ModalPresence>
      <ModalPresence>
        {tagBatchAction
          ? (
              <BatchInputDialog
                key={tagBatchAction}
                kind={tagBatchAction}
                count={chosenTags.length}
                busy={tagActBusy}
                progressText={batchProgress}
                suggestions={tagPathSuggestions}
                liveHint={value => batchLiveHint(tagBatchAction, value)}
                onClose={() => setTagBatchAction(null)}
                onSubmit={value => void tagBatchApply(value)}
              />
            )
          : null}
      </ModalPresence>
      <ModalPresence>
        {batchExitAsk
          ? (
              <ConfirmDialog
                title={batchExitAsk === 'tag'
                  ? `放弃已勾选的 ${chosenTags.length} 个标签？`
                  : `放弃已勾选的 ${chosenVenues.length} 个出处？`}
                confirmText="放弃"
                onConfirm={() => {
                  if (batchExitAsk === 'tag') {
                    setBatch(false)
                    setTagSel(new Set())
                  }
                  else {
                    setVenueBatch(false)
                    setVenueSel(new Set())
                  }
                  setBatchExitAsk(null)
                }}
                onCancel={() => setBatchExitAsk(null)}
              >
                <div className="mt-2 text-sm leading-relaxed text-muted">
                  退出批量选择会清空当前勾选。
                </div>
              </ConfirmDialog>
            )
          : null}
      </ModalPresence>
    </div>
  )
}

/**
 * @description 批量输入对话框的种类元数据。
 */
type BatchInputKind = 'venue-merge' | 'tag-move'

const BATCH_DIALOG_META: Record<BatchInputKind, {
  title: string
  label: string
  placeholder: string
  confirm: string
}> = {
  'venue-merge': {
    title: '批量并入出处',
    label: '目标名称',
    placeholder: '目标名称',
    confirm: '并入',
  },
  'tag-move': {
    title: '批量归类标签',
    label: '目标路径',
    placeholder: '如：图像分割 / 扩散模型',
    confirm: '归类',
  },
}

interface BatchInputDialogProps {
  /** 对话框种类（决定标题/文案/确认钮） */
  kind: BatchInputKind
  /** 已勾选条数 */
  count: number
  /** 提交执行中：按钮禁用防重复 */
  busy: boolean
  /** 批量循环进度文案（busy 时替代静态提示展示） */
  progressText?: string
  /** 目标候选（输入联想，按包含匹配取前 8 条） */
  suggestions?: string[]
  /** 输入值的实时语义提示（父组件按种类解析；danger=输入有误） */
  liveHint: (value: string) => { text: string, danger?: boolean }
  /** 关闭对话框 */
  onClose: () => void
  /** 提交输入值（父组件负责执行与关闭） */
  onSubmit: (value: string) => void
}

/**
 * @description 批量操作的路径/名称输入对话框：出处并入、标签批量移动与并入共用；V1 视觉（胶囊头+带框字段+图标确认），带目标联想与实时语义提示。
 */
function BatchInputDialog({ kind, count, busy, progressText, suggestions, liveHint, onClose, onSubmit }: BatchInputDialogProps) {
  const meta = BATCH_DIALOG_META[kind]
  const [value, setValue] = useState('')
  const trimmed = value.trim()
  const live = trimmed
    ? liveHint(trimmed)
    : null
  const matches = useMemo(() => {
    const key = trimmed.toLowerCase()
    if (!key || !suggestions)
      return []
    return suggestions.filter(s => s.toLowerCase().includes(key) && s.toLowerCase() !== key).slice(0, 8)
  }, [suggestions, trimmed])

  const submit = () => {
    if (!trimmed || busy)
      return
    onSubmit(trimmed)
  }

  return (
    <ModalShell
      z={OVERLAY_Z.modal}
      ariaLabelledBy="batch-input-title"
      escClose
      dismissOnBackdrop
      onDismiss={onClose}
      panelClassName="w-[30rem] rounded-[0.875rem] p-5 pb-4 shadow-[0_2px_6px_rgba(15,23,42,0.08),0_16px_44px_rgba(15,23,42,0.18)]"
    >
      <div className="flex items-center gap-2.5">
        <span className="flex min-w-0 items-center gap-2 rounded-full bg-blue-soft px-3.5 py-1.5">
          <span id="batch-input-title" className="truncate text-sm font-semibold text-accent">{meta.title}</span>
          <span className="flex-none rounded-full bg-panel px-2 py-px text-xs text-accent">
            {count}
            {' '}
            项
          </span>
        </span>
        <span className="min-w-4 flex-1" />
        <Button
          variant="ghost"
          type="button"
          size="icon-sm"
          aria-label="关闭"
          onClick={onClose}
        >
          <X />
        </Button>
      </div>
      <label htmlFor="batch-input-value" className="mt-5 block text-sm font-semibold text-muted">
        {meta.label}
      </label>
      <Input
        id="batch-input-value"
        size="underline"
        value={value}
        onChange={e => setValue(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter')
            submit()
        }}
        autoFocus
        spellCheck={false}
        placeholder={meta.placeholder}
        className="mt-2 py-1.5 text-base"
      />
      <SuggestRow matches={matches} onPick={setValue} />
      <div className="mt-2 min-h-5 text-sm leading-normal">
        {busy && progressText
          ? (
              <span className="text-faint">{progressText}</span>
            )
          : live
            ? (
                <span className={live.danger ? 'text-danger-text' : 'text-muted'}>{live.text}</span>
              )
            : null}
      </div>
      <DialogFooter
        className="mt-4"
        confirm={{
          label: meta.confirm,
          icon: <Check />,
          disabled: !trimmed || busy,
          onClick: submit,
        }}
      />
    </ModalShell>
  )
}

/**
 * @description 输入框下方的目标联想候选行（点选回填；无候选时不渲染）。
 */
function SuggestRow({ matches, onPick }: { matches: string[], onPick: (value: string) => void }) {
  if (matches.length === 0)
    return null
  return (
    <div className="mt-1.5 flex flex-wrap gap-1.5">
      {matches.map(s => (
        <Chip key={s} size="xs" onClick={() => onPick(s)}>
          {s}
        </Chip>
      ))}
    </div>
  )
}

/**
 * @description 解析标签改名目标（与主进程 renameTag 的路径语义一致的渲染层镜像），供对话框实时提示与按钮门控。
 * 同名判定折大小写（与主进程一致）。
 */
function resolveRenameTarget(tags: Tag[], tag: Tag, input: string): RenameResolution {
  const raw = input.trim()
  if (!raw)
    return { kind: 'invalid', msg: '名称不能为空' }
  const isPath = raw.includes('/')
  const segs = raw.split('/').map(s => s.trim()).filter(Boolean)
  if (segs.length === 0)
    return { kind: 'invalid', msg: '名称不能为空' }
  const byId = new Map(tags.map(t => [t.id, t] as const))
  const kidsOf = new Map<string, Tag[]>()
  const roots: Tag[] = []
  for (const t of tags) {
    const p = t.parentId && byId.get(t.parentId)
      ? t.parentId
      : null
    if (p) {
      const list = kidsOf.get(p)
      if (list)
        list.push(t)
      else kidsOf.set(p, [t])
    }
    else {
      roots.push(t)
    }
  }
  const siblingsUnder = (parent: string | null): Tag[] => parent === null
    ? roots
    : kidsOf.get(parent) ?? []
  let parent: string | null = tag.parentId ?? null
  /** 已解析前缀的段名（末段之前），缺链提示拼最终父路径用 */
  const resolved: string[] = []
  /** 首个缺失段起的剩余链段：目标父必然是新建链，末段不可能命中既有 twin */
  let missingSegs: string[] = []
  if (isPath) {
    // 沿已存在的最长前缀解析；缺失段由主进程自动创建，不再视为无效
    parent = null
    const chain = segs.slice(0, -1)
    let i = 0
    for (const seg of chain) {
      const node: Tag | undefined = siblingsUnder(parent).find(t => t.name.toLowerCase() === seg.toLowerCase())
      if (!node)
        break
      resolved.push(node.name)
      parent = node.id
      i++
    }
    missingSegs = chain.slice(i)
  }
  const leaf = segs.at(-1)
  if (!leaf)
    return { kind: 'invalid', msg: '名称不能为空' }
  const descendants = new Set<string>()
  const walk = (id: string): void => {
    for (const c of kidsOf.get(id) ?? []) {
      descendants.add(c.id)
      walk(c.id)
    }
  }
  walk(tag.id)
  if (parent !== null && (parent === tag.id || descendants.has(parent)))
    return { kind: 'invalid', msg: '不能移动或并入自身及其子级' }
  // 与主进程一致按精确比对判无操作：仅大小写差异是合法改名；链有缺失段时目标父是新建链，必非原位
  if (missingSegs.length === 0 && parent === (tag.parentId ?? null) && leaf === tag.name)
    return { kind: 'same' }
  const twin = missingSegs.length === 0
    ? siblingsUnder(parent).find(t => t.name.toLowerCase() === leaf.toLowerCase() && t.id !== tag.id)
    : undefined
  if (twin)
    return { kind: 'merge', twin, cross: isPath }
  if (isPath) {
    const idx = buildTagIndex(tags)
    return {
      kind: 'move-rename',
      parentPath: missingSegs.length > 0
        ? resolved.concat(missingSegs).join(' / ')
        : parent === null
          ? '顶级'
          : tagPathIn(idx, parent),
      leaf,
    }
  }
  return { kind: 'rename' }
}

interface VenueManageDialogProps {
  /** 待管理的出处条目 */
  venue: Venue
  /** 关闭对话框 */
  onClose: () => void
}

/**
 * @description 出处管理对话框：改名/并入与零引用删除集中一处；有未保存修改时关闭先确认。
 */
function VenueManageDialog({ venue, onClose }: VenueManageDialogProps) {
  const { venues, tags, renameVenue, deleteVenue } = useApp()
  const [name, setName] = useState(venue.name)
  const [tagInputOpen, setTagInputOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [confirmingDelete, setConfirmingDelete] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [confirmDiscard, setConfirmDiscard] = useState(false)
  const target = name.trim()
  const same = target === venue.name
  const dirty = !same
  const matched = target
    ? venues.find(v => v.name.toLowerCase() === target.toLowerCase() && v.id !== venue.id)
    : undefined
  const refCount = venue.count ?? 0
  /** 同名出处联想（排除自身） */
  const venueNameMatches = useMemo(() => {
    const key = name.trim().toLowerCase()
    if (!key)
      return []
    return venues
      .filter(v => v.name.toLowerCase().includes(key) && v.id !== venue.id)
      .map(v => v.name)
      .slice(0, 8)
  }, [venues, name, venue.id])

  /** 有未保存修改时，Esc/遮罩/关闭钮先走放弃确认 */
  const handleDismiss = () => {
    if (dirty)
      setConfirmDiscard(true)
    else onClose()
  }

  const save = async () => {
    if (!target || same || busy)
      return
    setBusy(true)
    try {
      const r = await renameVenue(venue.id, target)
      toast.success(r.merged
        ? `已并入「${target}」，${r.moved} 篇论文引用已更新`
        : '已改名')
      onClose()
    }
    catch (e) {
      toast.error(errMsg(e, '保存失败，请重试'))
      setBusy(false)
    }
  }

  const doDelete = async () => {
    if (deleting)
      return
    setDeleting(true)
    try {
      await deleteVenue(venue.id)
      setConfirmingDelete(false)
      toast.success('已删除')
      onClose()
    }
    catch (e) {
      toast.error(errMsg(e, '删除失败，请重试'))
      setDeleting(false)
    }
  }

  return (
    <>
      <ModalShell
        z={OVERLAY_Z.modal}
        ariaLabelledBy="venue-manage-title"
        escClose
        dismissOnBackdrop={!tagInputOpen}
        onDismiss={handleDismiss}
        panelClassName="w-[30rem] rounded-[0.875rem] p-5 pb-4 shadow-[0_2px_6px_rgba(15,23,42,0.08),0_16px_44px_rgba(15,23,42,0.18)]"
      >
        <div className="flex items-center gap-2.5">
          <span className="flex min-w-0 items-center gap-2 rounded-full bg-blue-soft px-3.5 py-1.5">
            <span id="venue-manage-title" className="truncate text-sm font-semibold text-accent">{venue.name}</span>
            <span className="flex-none rounded-full bg-panel px-2 py-px text-xs text-accent">
              {refCount}
              {' '}
              篇
            </span>
          </span>
          <span className="min-w-4 flex-1" />
          <Button
            variant="ghost"
            type="button"
            size="icon-sm"
            aria-label="关闭"
            onClick={handleDismiss}
          >
            <X />
          </Button>
        </div>
        <label htmlFor="venue-manage-name" className="mt-5 block text-sm font-semibold text-muted">
          名称
        </label>
        <Input
          id="venue-manage-name"
          size="underline"
          value={name}
          onChange={e => setName(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter')
              void save()
          }}
          autoFocus
          spellCheck={false}
          placeholder="输入名称…"
          className="mt-2 py-1.5 text-base"
        />
        <SuggestRow matches={venueNameMatches} onPick={setName} />
        {matched
          ? (
              <div className="mt-2 min-h-5 text-sm leading-normal text-muted">
                「
                {matched.name}
                」已存在（
                {matched.count ?? 0}
                {' '}
                篇）：保存后当前
                {' '}
                {refCount}
                {' '}
                篇论文将全部并入，本条目删除。
              </div>
            )
          : null}
        <VenueTags venue={venue} tags={tags} onEditingChange={setTagInputOpen} />
        <DialogFooter
          className="mt-7"
          confirm={{
            label: '保存',
            icon: <Check />,
            disabled: !target || same || busy,
            onClick: () => void save(),
          }}
        >
          <Button
            type="button"
            variant="ghost"
            className="mr-auto px-2.5 text-sm text-danger-text hover:bg-danger-soft"
            disabled={refCount > 0}
            title={refCount > 0
              ? '仅 0 篇引用的出处可删除'
              : undefined}
            onClick={() => setConfirmingDelete(true)}
          >
            <Trash2 />
            删除
          </Button>
        </DialogFooter>
      </ModalShell>
      <ModalPresence>
        {confirmingDelete
          ? (
              <ConfirmDialog
                title={`删除出处「${venue.name}」？`}
                busy={deleting}
                onConfirm={() => void doDelete()}
                onCancel={() => setConfirmingDelete(false)}
              >
                <div className="mt-2 text-sm leading-relaxed text-muted">
                  该出处没有被任何论文引用，删除后不可恢复。
                </div>
              </ConfirmDialog>
            )
          : null}
      </ModalPresence>
      <ModalPresence>
        {confirmDiscard
          ? (
              <ConfirmDialog
                title="放弃未保存的修改？"
                confirmText="放弃"
                onConfirm={() => {
                  setConfirmDiscard(false)
                  onClose()
                }}
                onCancel={() => setConfirmDiscard(false)}
              >
                <div className="mt-2 text-sm leading-relaxed text-muted">
                  关闭将丢失尚未保存的改名内容。
                </div>
              </ConfirmDialog>
            )
          : null}
      </ModalPresence>
    </>
  )
}

interface TagManageDialogProps {
  /** 待管理的标签 */
  tag: Tag
  /** 标签 id → 完整路径（当前名与并入目标展示用） */
  pathById: Map<string, string>
  /** 关闭对话框 */
  onClose: () => void
  /** 改名成功（非并入）后回调，供列表落点高亮 */
  onSaved?: (id: string) => void
}

/**
 * @description 标签管理对话框：改名/移动（a/b 路径寻址，跨级并入或移动+改名）、查看引用论文与摘除式删除集中一处；有未保存修改时关闭先确认。
 */
function TagManageDialog({ tag, pathById, onClose, onSaved }: TagManageDialogProps) {
  const { tags, tagCounts, tagDirectCounts, inheritedTagIds, renameTag, deleteTag, openTag, setTagColor } = useApp()
  const [name, setName] = useState(tag.name)
  /** 待存显式色（null=未改过，展示派生色）；无清除入口，选定即显式 */
  const [color, setColor] = useState<string | null>(tag.color ?? null)
  /** 自定义取色卡：null=收起；hex 为输入框自由文本，color 为最近一次合法值（渐变面显示用） */
  const [picker, setPicker] = useState<{ color: string, hex: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const [confirmingDelete, setConfirmingDelete] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [confirmDiscard, setConfirmDiscard] = useState(false)
  const res = useMemo(
    () => resolveRenameTarget(tags, tag, name),
    [tags, tag, name],
  )
  const refCount = tagDirectCounts[tag.id] ?? 0
  /** 本标签或其子级仍由期刊指标自动关联，改名后会停止继承 */
  const stopsInheritance = useMemo(() => branchContains(tags, tag.id, inheritedTagIds), [tags, tag.id, inheritedTagIds])
  /** 待删子树规模（含自身），确认文案用 */
  const subtreeCount = useMemo(() => subtreeSize(tags, tag.id), [tags, tag.id])
  /** 标签索引（色板行实时预览取有效色用） */
  const tagIndex = useMemo(() => buildTagIndex(tags), [tags])
  /** 目标路径联想（含自身路径排除） */
  const tagMatches = useMemo(() => {
    const own = pathById.get(tag.id) ?? ''
    const key = name.trim().toLowerCase()
    if (!key)
      return []
    return [
      ...pathById.values(),
    ]
      .filter(p => p.toLowerCase().includes(key) && p !== own)
      .slice(0, 8)
  }, [pathById, name, tag.id])
  const nameChanged = name.trim() !== tag.name
  const colorChanged = color !== (tag.color ?? null)
  const dirty = nameChanged || colorChanged
  /** 条目胶囊实时预览：未设显式色展示有效色（含继承），改色即切草稿色 */
  const previewFace = tagChipFace(color ?? effectiveTagColor(tag, tagIndex))

  /** 有未保存修改时，Esc/遮罩/关闭钮先走放弃确认 */
  const handleDismiss = () => {
    if (dirty)
      setConfirmDiscard(true)
    else onClose()
  }

  const save = async () => {
    const raw = name.trim()
    const wantRename = !!raw && res.kind !== 'same' && res.kind !== 'invalid'
    if ((!wantRename && !colorChanged) || busy)
      return
    setBusy(true)
    try {
      if (wantRename) {
        const r = await renameTag(tag.id, raw)
        toast.success(r.merged
          ? `已并入，${r.moved} 篇论文引用已更新`
          : '已改名')
        if (r.merged) {
          // 并入后源行删除，颜色无处可写
          onClose()
          return
        }
        onSaved?.(tag.id)
      }
      if (colorChanged && color)
        await setTagColor(tag.id, color)
      onClose()
    }
    catch (e) {
      toast.error(errMsg(e, '保存失败，请重试'))
      setBusy(false)
    }
  }

  const doDelete = async () => {
    if (deleting)
      return
    setDeleting(true)
    try {
      const r = await deleteTag([tag.id])
      setConfirmingDelete(false)
      toast.success(`已删除 ${r.removed} 个标签${r.affected > 0
        ? `，${r.affected} 篇论文已更新`
        : ''}`)
      onClose()
    }
    catch (e) {
      toast.error(errMsg(e, '删除失败，请重试'))
      setDeleting(false)
    }
  }

  /** 取色卡「完成」：HEX 合法才写入色草稿（非法时按钮已禁用，此处再守一道） */
  const commitPicker = () => {
    if (!picker)
      return
    const hex = picker.hex.trim().toLowerCase()
    if (!isHexColor(hex))
      return
    setColor(hex)
    setPicker(null)
  }

  return (
    <>
      <ModalShell
        z={OVERLAY_Z.modal}
        ariaLabelledBy="tag-manage-title"
        escClose
        dismissOnBackdrop
        onDismiss={handleDismiss}
        panelClassName="w-[32rem] p-5"
      >
        <div className="flex items-center gap-2.5">
          <span
            className="flex min-w-0 items-center gap-2 rounded-full px-3.5 py-1.5"
            style={previewFace}
          >
            <span id="tag-manage-title" className="truncate text-sm font-semibold">
              {pathById.get(tag.id) ?? tag.name}
            </span>
            <span className="flex-none rounded-full bg-panel px-2 py-px text-xs" style={{ color: previewFace.color }}>
              {tagCounts[tag.id] ?? 0}
              {' '}
              篇
            </span>
          </span>
          <span className="min-w-4 flex-1" />
          <Button
            variant="ghost"
            type="button"
            size="icon-sm"
            aria-label="关闭"
            onClick={handleDismiss}
          >
            <X />
          </Button>
        </div>
        <label htmlFor="tag-manage-name" className="mt-5 block text-sm font-semibold text-muted">
          新名称
        </label>
        <Input
          id="tag-manage-name"
          size="underline"
          value={name}
          onChange={e => setName(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter')
              void save()
          }}
          autoFocus
          spellCheck={false}
          placeholder="输入新名称…"
          className="mt-2 py-1.5 text-base"
        />
        <SuggestRow matches={tagMatches} onPick={setName} />
        {res.kind === 'invalid'
          ? (
              <div className="mt-2 min-h-5 text-sm leading-normal text-danger-text">{res.msg}</div>
            )
          : null}
        {res.kind === 'merge'
          ? (
              <div className="mt-2 min-h-5 text-sm leading-normal text-muted">
                「
                {pathById.get(res.twin.id) ?? res.twin.name}
                」已存在（
                {tagDirectCounts[res.twin.id] ?? 0}
                {' '}
                篇）：保存后当前
                {' '}
                {refCount}
                {' '}
                篇论文的引用将并入，本条目删除。
              </div>
            )
          : null}
        {res.kind === 'move-rename'
          ? (
              <div className="mt-2 min-h-5 text-sm leading-normal text-muted">
                将归类到「
                {res.parentPath}
                」下并改名为「
                {res.leaf}
                」（缺失层级自动创建）。
              </div>
            )
          : null}
        {stopsInheritance && res.kind !== 'same' && res.kind !== 'invalid'
          ? (
              <div className="mt-2 min-h-5 text-sm leading-normal text-muted">
                该标签或其子级正由期刊等级自动关联：保存后相关论文改为手动挂载，并停止自动更新。
              </div>
            )
          : null}
        <div className="mt-5">
          <div className="text-sm font-semibold text-muted">颜色</div>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            {TAG_COLOR_SWATCHES.map(c => (
              <Button
                key={c}
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label={`设为颜色 ${c}`}
                aria-pressed={color === c}
                title={color === c
                  ? '当前颜色'
                  : undefined}
                className={cn(
                  'rounded-full p-0',
                  color === c && 'ring-2 ring-accent-line ring-offset-2 ring-offset-panel',
                )}
                style={{ background: c }}
                onClick={() => setColor(c)}
              />
            ))}
            {/* 自定义格：显式色不在色相快选内时直接显示该色，否则显示吸管图标 */}
            {(() => {
              const custom = color != null && !TAG_COLOR_SWATCHES.includes(color)
              return (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  aria-label="自定义颜色"
                  aria-pressed={picker != null || custom}
                  title="自定义颜色"
                  className={cn(
                    'rounded-full p-0',
                    (picker != null || custom) && 'ring-2 ring-accent-line ring-offset-2 ring-offset-panel',
                  )}
                  style={custom
                    ? { background: color }
                    : undefined}
                  onClick={() => (picker
                    ? setPicker(null)
                    : setPicker({
                        color: color ?? effectiveTagColor(tag, tagIndex),
                        hex: color ?? '',
                      }))}
                >
                  {custom
                    ? null
                    : <Pipette />}
                </Button>
              )
            })()}
          </div>
          {picker
            ? (
                <div className="ann-picker mt-2 flex gap-3.5 rounded-lg border border-panel-border bg-panel-soft p-3.5 shadow-pb-md">
                  <Sketch
                    color={isHexColor(picker.hex.trim().toLowerCase())
                      ? picker.hex.trim().toLowerCase()
                      : picker.color}
                    disableAlpha
                    width={170}
                    presetColors={false}
                    editableDisable={false}
                    style={{ background: 'transparent', boxShadow: 'none' }}
                    onChange={(c) => {
                      setPicker(p => (p
                        ? { ...p, color: c.hex, hex: c.hex }
                        : p))
                    }}
                  />
                  <div className="flex min-w-0 flex-1 flex-col justify-between pt-1 pb-0.5">
                    <Input
                      value={picker.hex}
                      spellCheck={false}
                      aria-label="颜色 HEX 值"
                      placeholder="#2383e2"
                      onChange={e => setPicker(p => (p
                        ? { ...p, hex: e.target.value }
                        : p))}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter')
                          commitPicker()
                      }}
                      className="h-pane-label text-sm"
                    />
                    <div className="flex justify-end gap-1.5">
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => setPicker(null)}
                      >
                        取消
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        disabled={!isHexColor(picker.hex.trim().toLowerCase())}
                        onClick={commitPicker}
                      >
                        <Check />
                        完成
                      </Button>
                    </div>
                  </div>
                </div>
              )
            : null}
        </div>
        <DialogFooter
          className="mt-4 gap-1.5"
          confirm={{
            label: res.kind === 'merge'
              ? '并入'
              : '保存',
            icon: <Check />,
            disabled: !dirty || res.kind === 'invalid' || busy,
            onClick: () => void save(),
          }}
        >
          <Button
            type="button"
            variant="ghost"
            className="px-2.5 text-sm text-danger-text hover:bg-danger-soft"
            onClick={() => setConfirmingDelete(true)}
          >
            <Trash2 />
            删除
          </Button>
          <Button
            type="button"
            variant="ghost"
            className="mr-auto px-2.5 text-sm"
            onClick={() => openTag(tag.id)}
          >
            <ExternalLink />
            查看引用
          </Button>
        </DialogFooter>
      </ModalShell>
      <ModalPresence>
        {confirmingDelete
          ? (
              <ConfirmDialog
                title={subtreeCount === 1
                  ? `删除标签「${tag.name}」？`
                  : `删除标签「${tag.name}」（含子标签共 ${subtreeCount} 个）？`}
                busy={deleting}
                onConfirm={() => void doDelete()}
                onCancel={() => setConfirmingDelete(false)}
              >
                <div className="mt-2 text-sm leading-relaxed text-muted">
                  引用这些标签的论文将移除它们，论文本身不受影响；操作不可恢复。
                </div>
              </ConfirmDialog>
            )
          : null}
      </ModalPresence>
      <ModalPresence>
        {confirmDiscard
          ? (
              <ConfirmDialog
                title="放弃未保存的修改？"
                confirmText="放弃"
                onConfirm={() => {
                  setConfirmDiscard(false)
                  onClose()
                }}
                onCancel={() => setConfirmDiscard(false)}
              >
                <div className="mt-2 text-sm leading-relaxed text-muted">
                  关闭将丢失尚未保存的改名内容。
                </div>
              </ConfirmDialog>
            )
          : null}
      </ModalPresence>
    </>
  )
}

/**
 * @description 计算标签子树规模（含自身）。
 */
function subtreeSize(tags: Tag[], id: string): number {
  return subtreeTotal(tags, [id])
}

/**
 * @description 判断给定标签的子树（含自身）中是否有标签命中 ids。
 */
function branchContains(tags: Tag[], rootId: string, ids: ReadonlySet<string>): boolean {
  const parentOf = new Map(tags.map(t => [t.id, t.parentId ?? null] as const))
  return [...ids].some((id) => {
    // 步数封顶为标签总数：父链成环时仍然终止
    for (let cursor: string | null | undefined = id, step = 0; cursor && step <= tags.length; step++) {
      if (cursor === rootId)
        return true
      cursor = parentOf.get(cursor) ?? null
    }
    return false
  })
}

/**
 * @description 计算多个标签子树的总规模（跨根去重，含自身）。
 */
function subtreeTotal(tags: Tag[], ids: string[]): number {
  const seen = new Set<string>()
  const count = (tid: string): number => {
    if (seen.has(tid))
      return 0
    seen.add(tid)
    let n = 1
    for (const t of tags) {
      if (t.parentId === tid)
        n += count(t.id)
    }
    return n
  }
  return ids.reduce((sum, id) => sum + count(id), 0)
}
