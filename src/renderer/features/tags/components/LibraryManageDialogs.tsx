import { useApp } from '@renderer/app/hooks/useApp'
import { Button } from '@renderer/components/ui/Button'
import { Chip } from '@renderer/components/ui/Chip'
import { Input } from '@renderer/components/ui/Input'
import ModalShell, { ModalPresence } from '@renderer/components/ui/ModalShell'
import ConfirmDialog from '@renderer/components/widget/ConfirmDialog'
import { DialogFooter } from '@renderer/components/widget/DialogFooter'
import VenueTags from '@renderer/features/tags/components/VenueTags'
import { branchContains, errMsg, resolveRenameTarget, subtreeSize } from '@renderer/features/tags/lib/libraryManagement'
import { cn } from '@renderer/lib/cn'
import { OVERLAY_Z } from '@renderer/styles/overlayZ'
import { buildTagIndex } from '@shared/lib/paperOrder'
import { effectiveTagColor, isHexColor, TAG_COLOR_SWATCHES, tagChipFace } from '@shared/lib/tagColor'
import { type Tag, type Venue } from '@shared/types'
import Sketch from '@uiw/react-color-sketch'
import { Check, ExternalLink, Pipette, Trash2, X } from 'lucide-react'
import { useMemo, useState } from 'react'
import toast from 'react-hot-toast'

/**
 * @description 批量输入对话框的种类元数据。
 */
export type BatchInputKind = 'venue-merge' | 'tag-move'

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
export function BatchInputDialog({ kind, count, busy, progressText, suggestions, liveHint, onClose, onSubmit }: BatchInputDialogProps) {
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

interface VenueManageDialogProps {
  /** 待管理的出处条目 */
  venue: Venue
  /** 关闭对话框 */
  onClose: () => void
}

/**
 * @description 出处管理对话框：改名/并入与零引用删除集中一处；有未保存修改时关闭先确认。
 */
export function VenueManageDialog({ venue, onClose }: VenueManageDialogProps) {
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
export function TagManageDialog({ tag, pathById, onClose, onSaved }: TagManageDialogProps) {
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
