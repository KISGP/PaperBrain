import type { WordbookEntry } from '@shared/types'
import { Plus, Search, Trash2 } from 'lucide-react'
// 词句收藏页：个人收藏的单词/短语（原文 + 释义），支持搜索、编辑释义、删除、手动新建。
import { useEffect, useMemo, useRef, useState } from 'react'
import toast from 'react-hot-toast'
import { TitlebarControlsSlot } from '@/app/components/TitlebarControls'
import { Button } from '@/components/ui/Button'
import { useIpcEvents } from '@/hooks/useIpcEvents'
import { cn } from '@/lib/cn'
import { INLINE_INPUT_CLS } from '@/styles/formField'

// 搜索框沿用行内输入家族（accent 边、panel 底），仅放大内边距适配独立搜索行。
const INPUT_CLS = cn(INLINE_INPUT_CLS, 'px-2 py-1')

/**
 * 词句收藏视图。
 *
 * @description 全局一本收藏夹：首行是搜索框与新建入口，条目以卡片列出词/短语与释义，支持就地编辑释义、删除。
 * @remarks 数据经 window.api 的 wordbook_* 命令读写；新增去重在主进程按文本判定。
 * 新建入口开出浮层表单，点击浮层外部、按 Esc 或「取消」关闭并清空草稿。
 */
export default function Wordbook() {
  const [entries, setEntries] = useState<WordbookEntry[]>([])
  const [q, setQ] = useState('')
  const [creating, setCreating] = useState(false)
  const [newText, setNewText] = useState('')
  const [newMeaning, setNewMeaning] = useState('')
  const [editId, setEditId] = useState<string | null>(null)
  const [editMeaning, setEditMeaning] = useState('')
  const createRef = useRef<HTMLDivElement | null>(null)
  const skipMeaningBlurSaveRef = useRef(false)

  const reload = async () => {
    try {
      const res = await window.api.wordbookList()
      setEntries(res.entries)
    }
    catch (e) {
      toast.error(String((e as Error)?.message || e))
    }
  }
  useIpcEvents(() => {
    void reload()
    // 阅读窗划词收藏等他窗写入经 wordbook-changed 广播,本页自动重取保持同步
    const off = window.api.on('wordbook-changed', () => {
      void reload()
    })
    return [off]
  })

  /** 关闭新建浮层并清空草稿 */
  const closeCreate = () => {
    setCreating(false)
    setNewText('')
    setNewMeaning('')
  }

  useEffect(() => {
    if (!creating)
      return
    /** 点击浮层与触发按钮之外的区域时收起浮层 */
    const onPointerDown = (e: MouseEvent) => {
      if (createRef.current && !createRef.current.contains(e.target as Node))
        closeCreate()
    }
    document.addEventListener('mousedown', onPointerDown)
    return () => document.removeEventListener('mousedown', onPointerDown)
  }, [creating])

  const filtered = useMemo(() => {
    const k = q.trim().toLowerCase()
    if (!k)
      return entries
    return entries.filter(
      e =>
        e.text.toLowerCase().includes(k) || e.meaning.toLowerCase().includes(k),
    )
  }, [entries, q])

  const add = async () => {
    const text = newText.trim()
    if (!text)
      return
    try {
      const res = await window.api.wordbookAdd(text, newMeaning.trim())
      if (res.ok) {
        closeCreate()
        await reload()
      }
      else if (res.exists) {
        toast('已在词句收藏中')
      }
      else if (res.error) {
        toast.error(res.error)
      }
    }
    catch (e) {
      toast.error(String((e as Error)?.message || e))
    }
  }

  const saveMeaning = async (id: string) => {
    try {
      const res = await window.api.wordbookUpdate(id, editMeaning.trim())
      if (!res.ok && res.error) {
        toast.error(res.error)
        return
      }
      setEditId(null)
      setEditMeaning('')
      await reload()
    }
    catch (e) {
      toast.error(String((e as Error)?.message || e))
    }
  }

  const del = async (id: string) => {
    try {
      await window.api.wordbookDelete(id)
      await reload()
    }
    catch (e) {
      toast.error(String((e as Error)?.message || e))
    }
  }

  return (
    <div className="flex h-full flex-col overflow-hidden">
      {/* 工具条：搜索 + 新建浮层入口 */}
      <div
        className="relative z-40 flex min-h-11 flex-none items-center gap-2 border-b border-hairline pl-3.5 py-2 pr-titlebar-reserve"
        data-drag-region
      >
        <div className="relative flex min-w-0 max-w-48 flex-1 items-center [-webkit-app-region:no-drag]">
          <Search
            size={13}
            className="pointer-events-none absolute left-2.25 text-faint"
          />
          <input
            value={q}
            onChange={e => setQ(e.target.value)}
            placeholder="搜索词或释义…"
            className={`${INPUT_CLS} w-full bg-panel-soft pl-7`}
          />
        </div>
        <div
          ref={createRef}
          className="relative flex-none [-webkit-app-region:no-drag]"
        >
          <Button
            variant="ghost"
            type="button"
            onClick={() => (creating
              ? closeCreate()
              : setCreating(true))}
            aria-label="新建"
            aria-expanded={creating}
            title="新建"
            className={
              `flex h-7 w-7 items-center justify-center rounded-md border bg-transparent transition-colors ${
                creating
                  ? 'border-accent text-accent'
                  : 'border-hairline text-muted hover:bg-hover hover:text-text'}`
            }
          >
            <Plus size={15} />
          </Button>
          {creating && (
            <div className="absolute left-0 top-8.5 z-30 flex w-74 flex-col gap-2 rounded-lg border border-chipborder bg-panel p-3 shadow-pb-float">
              <label className="flex flex-col gap-1">
                <span className="text-xs text-faint">单词或短语</span>
                <input
                  autoFocus
                  value={newText}
                  onChange={e => setNewText(e.target.value)}
                  placeholder=""
                  className={INPUT_CLS}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter')
                      void add()
                    if (e.key === 'Escape')
                      closeCreate()
                  }}
                />
              </label>
              <label className="flex flex-col gap-1">
                <span className="text-xs text-faint">释义</span>
                <input
                  value={newMeaning}
                  onChange={e => setNewMeaning(e.target.value)}
                  placeholder="释义"
                  className={INPUT_CLS}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter')
                      void add()
                    if (e.key === 'Escape')
                      closeCreate()
                  }}
                />
              </label>
              <div className="flex justify-end gap-2 pt-0.5">
                <Button
                  variant="ghost"
                  type="button"
                  onClick={closeCreate}
                  className="flex h-6.5 items-center rounded-md border border-hairline bg-transparent px-2.5 text-sm text-muted transition-colors hover:bg-hover"
                >
                  取消
                </Button>
                <Button
                  variant="ghost"
                  type="button"
                  onClick={() => void add()}
                  className="flex h-6.5 items-center rounded-md border border-accent bg-accent px-2.5 text-sm font-semibold text-white transition-colors hover:opacity-90"
                >
                  添加
                </Button>
              </div>
            </div>
          )}
        </div>
        <TitlebarControlsSlot />
      </div>

      {/* 列表 */}
      <div className="min-h-0 flex-1 overflow-y-auto px-2.5 py-1.5">
        {filtered.length === 0
          ? (
              <div className="py-16 text-center text-base text-faint">
                {entries.length === 0
                  ? '还没有收藏。'
                  : '没有匹配的条目。'}
              </div>
            )
          : (
              <ul className="flex flex-col">
                {filtered.map(it => (
                  <li
                    key={it.id}
                    className="group my-0.75 grid grid-cols-[minmax(0,1fr)_1.5rem] items-start gap-2 rounded-md border border-hairline bg-panel-soft px-2.5 py-1.75 transition-colors hover:border-chipborder hover:bg-hover"
                  >
                    <div className="min-w-0">
                      <div className="select-text wrap-break-word text-base font-semibold text-text">
                        {it.text}
                      </div>
                      {editId === it.id
                        ? (
                            <input
                              autoFocus
                              value={editMeaning}
                              onChange={e => setEditMeaning(e.target.value)}
                              className={cn(INPUT_CLS, ' mt-1 w-full')}
                              onBlur={() => {
                                if (skipMeaningBlurSaveRef.current) {
                                  skipMeaningBlurSaveRef.current = false
                                  return
                                }
                                void saveMeaning(it.id)
                              }}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter')
                                  e.currentTarget.blur()
                                if (e.key === 'Escape') {
                                  skipMeaningBlurSaveRef.current = true
                                  e.currentTarget.blur()
                                  setEditId(null)
                                  setEditMeaning('')
                                }
                              }}
                            />
                          )
                        : (
                            <Button
                              variant="ghost"
                              type="button"
                              onClick={(event) => {
                                const selection = window.getSelection()
                                if (
                                  selection
                                  && !selection.isCollapsed
                                  && (event.currentTarget.contains(selection.anchorNode)
                                    || event.currentTarget.contains(selection.focusNode))
                                ) {
                                  return
                                }
                                setEditId(it.id)
                                setEditMeaning(it.meaning)
                              }}
                              className="mt-0.5 block w-full cursor-text wrap-break-word rounded border-0 bg-transparent p-0 text-left text-sm leading-[1.55] text-muted transition-colors hover:text-text"
                            >
                              {it.meaning
                                ? (
                                    <span className="select-text">{it.meaning}</span>
                                  )
                                : (
                                    <span className="text-faint">（无释义，点击添加）</span>
                                  )}
                            </Button>
                          )}
                    </div>
                    <Button
                      variant="ghost"
                      type="button"
                      onClick={() => void del(it.id)}
                      className="mt-0.5 flex justify-center text-faint opacity-0 transition-opacity hover:text-text group-hover:opacity-100 focus-visible:opacity-100"
                      aria-label="删除"
                      title="删除"
                    >
                      <Trash2 size={13} />
                    </Button>
                  </li>
                ))}
              </ul>
            )}
      </div>
    </div>
  )
}
