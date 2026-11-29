import type { AnnColor } from '@shared/lib/annColors'
import { annColorsOf } from '@shared/lib/annColors'
import { useQueryClient } from '@tanstack/react-query'
import Sketch from '@uiw/react-color-sketch'
import { ArrowLeft, ArrowRight, Check, Plus, Trash2 } from 'lucide-react'
// 设置页「标注颜色」行：整张色板管理（增/改/排序/删 + 语义描述编辑，描述随会话注入 AI 选色）。
// 添加/编辑展开为行下 520px 编辑卡（右对齐）：左列自定义取色器，右列 HEX 与语义描述填充输入，
// 动作收在右列底部；取色器用 @uiw/react-color-sketch（disableAlpha，关内置预设色与输入行、透明底），
// 渐变面高度由 .ann-picker 的 CSS 覆盖（组件内联 150px 定高）。
// 变更即写 settings.annotationColors 并广播 ann-colors-changed，阅读窗监听后同步色板。
// 删除保护：色板至少保留一个颜色（AI 选色与手动批注的底线）。
import { useEffect, useState } from 'react'
import toast from 'react-hot-toast'
import { useApp } from '@/app/hooks/useApp'
import { Button } from '@/components/ui/Button'
import IconButton from '@/components/ui/IconButton'
import { cn } from '@/lib/cn'
import { emit } from '@/lib/ipc'
import { saveSetting } from '@/lib/settings'
import { SettingRow } from '../ui'

/**
 * @description 编辑态：现有色的下标，或新增。
 */
type Editing
  = | { index: number, color: string, desc: string }
    | { index: 'new', color: string, desc: string }

const SWATCH
  = 'flex h-6 w-6 flex-none items-center justify-center rounded-full ring-1 ring-black/10'

/**
 * @description 完整 6 位 HEX（小写 #rrggbb）；不完整输入在提交侧被拦下。
 */
const HEX_RE = /^#[0-9a-f]{6}$/

/**
 * @description 填充式输入框：无外框、chipbg 底、聚焦描边。
 */
const FILLED
  = 'h-[34px] rounded-lg border border-transparent bg-chipbg px-2.5 text-base text-text outline-none transition-colors focus:border-accent'

/**
 * @description 编辑卡动作行的安静图标按钮。
 */
const GHOST_ICON
  = 'flex h-6 w-6 cursor-pointer items-center justify-center rounded-md border-0 bg-transparent p-0 text-muted transition-colors hover:bg-hover disabled:cursor-default disabled:opacity-40'

/**
 * @description 随机柔和色的 HEX 形式（h 均匀随机、s=70%、l=62%），作为新增色的初值。
 */
function randomPastel(): string {
  const h = Math.floor(Math.random() * 360)
  const s = 0.7
  const l = 0.62
  const ch = (n: number) => {
    const k = (n + h / 30) % 12
    const a = s * Math.min(l, 1 - l)
    const v = l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1))
    return Math.round(255 * v)
      .toString(16)
      .padStart(2, '0')
  }
  return `#${ch(0)}${ch(8)}${ch(4)}`
}

export default function AnnColors() {
  const { settings } = useApp()
  const qc = useQueryClient()
  const colors = annColorsOf(settings)
  const [editing, setEditing] = useState<Editing | null>(null)

  // Esc 直接放弃本次编辑（编辑卡无遮罩，需要独立退出键）
  useEffect(() => {
    if (!editing)
      return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape')
        setEditing(null)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [editing])

  const save = async (next: AnnColor[]) => {
    const ok = await saveSetting({ annotationColors: next })
    void qc.invalidateQueries({
      queryKey: ['config'],
    })
    if (!ok)
      return
    try {
      emit('ann-colors-changed', { colors: next })
    }
    catch {
      /* 事件桥不可用则忽略 */
    }
  }

  const commit = async () => {
    if (!editing)
      return
    const hex = editing.color.toLowerCase()
    // HEX 未填满 6 位：可见提示而非静默 no-op（确认钮恒可点，用户需要知道没保存）
    if (!HEX_RE.test(hex)) {
      toast.error('色值需填满 6 位十六进制（如 #2383e2）')
      return
    }
    const desc = editing.desc.trim()
    const entry: AnnColor = desc
      ? { c: hex, desc }
      : { c: hex }
    if (editing.index === 'new') {
      // 去重：与已有色相同则不加
      if (colors.some(c => c.c === hex)) {
        setEditing(null)
        return
      }
      await save([...colors, entry])
    }
    else {
      const next = colors.map((c, i) => (i === editing.index
        ? entry
        : c))
      if (next.some((c, i) => i !== editing.index && c.c === hex)) {
        // 改成与别的条目撞色：拒绝（保持原表）
        setEditing(null)
        return
      }
      await save(next)
    }
    setEditing(null)
  }

  /** HEX 输入：只收 0-6 位十六进制并归一为小写 # 前缀；不完整值留在输入里，取色器停在最后有效色 */
  const setHex = (raw: string) => {
    const digits = raw
      .replace(/^#/, '')
      .replace(/[^0-9a-f]/gi, '')
      .slice(0, 6)
    setEditing(cur =>
      cur
        ? { ...cur, color: `#${digits.toLowerCase()}` }
        : cur,
    )
  }

  const removeAt = async (i: number) => {
    if (colors.length <= 1)
      return
    await save(colors.filter((_, idx) => idx !== i))
    setEditing(null)
  }

  const move = async (i: number, dir: -1 | 1) => {
    const j = i + dir
    if (j < 0 || j >= colors.length)
      return
    const next = [...colors];
    [next[i], next[j]] = [next[j], next[i]]
    await save(next)
    setEditing({ index: j, color: next[j].c, desc: next[j].desc ?? '' })
  }

  const dirty = editing
    ? editing.index !== 'new'
    && (colors[editing.index]?.c.toLowerCase() !== editing.color.toLowerCase()
      || colors[editing.index]?.desc !== editing.desc.trim())
    : false

  return (
    <div>
      <SettingRow
        label="标注颜色"
        control={(
          <div className="flex flex-wrap items-center justify-end gap-1.5">
            {colors.map((c, i) => (
              <Button
                key={c.c + i}
                type="button"
                className={cn(SWATCH, ' cursor-pointer')}
                style={{ background: c.c }}
                title={c.desc
                  ? `${c.c} · ${c.desc}`
                  : c.c}
                aria-label={`标注颜色 ${c.desc || c.c}`}
                onClick={() =>
                  setEditing({ index: i, color: c.c, desc: c.desc ?? '' })}
              />
            ))}
            <IconButton
              label="添加标注颜色"
              onClick={() =>
                setEditing({
                  index: 'new',
                  color: randomPastel(),
                  desc: '',
                })}
            >
              <Plus size={14} />
            </IconButton>
          </div>
        )}
      />

      {/* 编辑卡 */}
      {editing && (
        <div className="ann-picker ml-auto mt-0.5 mb-3 flex w-[520px] gap-[18px] rounded-[14px] border border-white/[0.06] bg-panel p-4 shadow-[0_8px_28px_rgba(0,0,0,0.35)]">
          <div className="flex-none">
            <Sketch
              color={editing.color}
              disableAlpha
              width={170}
              presetColors={false}
              editableDisable={false}
              style={{ background: 'transparent', boxShadow: 'none' }}
              onChange={c =>
                setEditing(cur => (cur
                  ? { ...cur, color: c.hex }
                  : cur))}
            />
          </div>
          <div className="flex min-w-0 flex-1 pt-3 flex-col justify-between space-y-1.5">
            <div className="mb-1 text-xs tracking-[0.05em] text-faint">
              语义描述
            </div>
            <input
              value={editing.color}
              spellCheck={false}
              aria-label="颜色 HEX 值"
              onChange={e => setHex(e.target.value)}
              className={cn(FILLED, ' w-[140px]')}
            />
            <div>
              <div className="mb-1 text-xs tracking-[0.05em] text-faint">
                语义描述
              </div>
              <input
                value={editing.desc}
                placeholder="AI 选色依据，如：核心观点"
                aria-label="语义描述"
                onChange={e =>
                  setEditing(cur =>
                    cur
                      ? { ...cur, desc: e.target.value }
                      : cur,
                  )}
                className={cn(FILLED, ' w-full placeholder:text-faint')}
              />
            </div>
            <div className="flex items-center">
              {editing.index !== 'new'
                ? (
                    <>
                      <Button
                        variant="ghost"
                        type="button"
                        className={GHOST_ICON}
                        title="左移"
                        aria-label="左移"
                        disabled={editing.index <= 0}
                        onClick={() => void move(editing.index, -1)}
                      >
                        <ArrowLeft size={14} />
                      </Button>
                      <Button
                        variant="ghost"
                        type="button"
                        className={cn(GHOST_ICON, ' mr-1')}
                        title="右移"
                        aria-label="右移"
                        disabled={editing.index >= colors.length - 1}
                        onClick={() => void move(editing.index, 1)}
                      >
                        <ArrowRight size={14} />
                      </Button>
                      <Button
                        variant="destructive"
                        type="button"
                        className="flex h-6 cursor-pointer items-center gap-[5px] rounded-full border-0 bg-transparent px-2 text-xs text-danger-text transition-colors hover:bg-danger-soft disabled:cursor-default disabled:opacity-40"
                        title={
                          colors.length <= 1
                            ? '至少保留一个颜色'
                            : '删除该颜色'
                        }
                        disabled={colors.length <= 1}
                        onClick={() => void removeAt(editing.index)}
                      >
                        <Trash2 size={12} />
                        删除
                      </Button>
                    </>
                  )
                : null}
              <div className="flex-1" />
              <Button
                variant="ghost"
                type="button"
                className="flex h-6 cursor-pointer items-center rounded-full border-0 bg-transparent px-2.5 text-xs text-muted transition-colors hover:bg-hover"
                onClick={() => setEditing(null)}
              >
                取消
              </Button>
              <Button
                variant="default"
                type="button"
                autoFocus
                className={cn(
                  'ml-1.5 flex h-6 cursor-pointer items-center rounded-full border-0 px-3 text-xs transition-colors ',
                  editing.index === 'new' || dirty
                    ? 'bg-primary text-primary-text hover:opacity-90'
                    : 'bg-transparent text-muted hover:bg-hover',
                )}
                onClick={() => void commit()}
              >
                {editing.index === 'new'
                  ? (
                      <>
                        <Check size={12} />
                        添加
                      </>
                    )
                  : (
                      '完成'
                    )}
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
