/**
 * @description 词句收藏页：个人收藏的单词/短语（原文 + 释义），支持搜索、编辑释义、删除、手动新建。
 */

import { TitlebarControlsSlot } from '@renderer/app/components/TitlebarControls'
import { Button } from '@renderer/components/ui/Button'
import { Input } from '@renderer/components/ui/Input'
import ScrollPane from '@renderer/components/ui/ScrollPane'
import { SearchField } from '@renderer/components/ui/SearchField'
import { VirtualRows } from '@renderer/components/widget/VirtualRows'
import { addWordbookEntry } from '@renderer/features/wordbook/lib/addEntry'
import { useIpcEvents } from '@renderer/hooks/useIpcEvents'
import { cn } from '@renderer/lib/cn'
import { useDismiss } from '@renderer/lib/useDismiss'
import { type WordbookEntry } from '@shared/types'
import { Plus, Trash2 } from 'lucide-react'
import { useCallback, useMemo, useRef, useState } from 'react'
import toast from 'react-hot-toast'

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
  const closeCreate = useCallback(() => {
    setCreating(false)
    setNewText('')
    setNewMeaning('')
  }, [])
  useDismiss(creating, createRef, closeCreate)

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
    if (await addWordbookEntry(text, newMeaning.trim())) {
      closeCreate()
      await reload()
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
        className="relative z-40 flex min-h-11 flex-none items-center gap-2 border-b border-hairline py-2 pr-titlebar-reserve pl-3.5"
        data-drag-region
      >
        <SearchField
          className="max-w-48 min-w-0 flex-1 [-webkit-app-region:no-drag]"
          value={q}
          onChange={e => setQ(e.target.value)}
          placeholder="搜索词或释义…"
        />
        <div
          ref={createRef}
          className="relative flex-none [-webkit-app-region:no-drag]"
        >
          <Button
            variant="ghost"
            type="button"
            size="icon-sm"
            onClick={() => (creating
              ? closeCreate()
              : setCreating(true))}
            aria-label="新建"
            aria-expanded={creating}
            title="新建"
            className={cn(creating && 'text-accent hover:text-accent')}
          >
            <Plus />
          </Button>
          {creating && (
            <div className="absolute top-8.5 left-0 z-30 flex w-74 flex-col gap-2 rounded-lg border border-chipborder bg-panel p-3 shadow-pb-float">
              <label className="flex flex-col gap-1">
                <span className="text-xs text-faint">单词或短语</span>
                <Input
                  autoFocus
                  value={newText}
                  onChange={e => setNewText(e.target.value)}
                  placeholder=""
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
                <Input
                  value={newMeaning}
                  onChange={e => setNewMeaning(e.target.value)}
                  placeholder="释义"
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
                  size="sm"
                  onClick={closeCreate}
                >
                  取消
                </Button>
                <Button
                  type="button"
                  size="sm"
                  onClick={() => void add()}
                >
                  <Plus />
                  添加
                </Button>
              </div>
            </div>
          )}
        </div>
        <TitlebarControlsSlot />
      </div>

      {/* 列表 */}
      <ScrollPane className="min-h-0 flex-1">
        <div className="px-2.5 py-1.5">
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
                  <VirtualRows items={filtered} rowHeight={76} keep={it => editId === it.id}>
                    {it => (
                      <li
                        key={it.id}
                        className="group my-0.75 grid grid-cols-[minmax(0,1fr)_1.5rem] items-start gap-2 rounded-md border border-hairline bg-panel-soft px-2.5 py-1.75 transition-colors hover:border-chipborder hover:bg-hover"
                      >
                        <div className="min-w-0">
                          <div className="text-base font-semibold wrap-break-word text-text select-text">
                            {it.text}
                          </div>
                          {editId === it.id
                            ? (
                                <Input
                                  size="inline"
                                  autoFocus
                                  value={editMeaning}
                                  onChange={e => setEditMeaning(e.target.value)}
                                  className="mt-1"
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
                                  className="mt-0.5 block w-full cursor-text p-0 text-left text-sm leading-[1.55] wrap-break-word whitespace-normal"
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
                          size="icon-xs"
                          className="mt-0.5 opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
                          onClick={() => void del(it.id)}
                          aria-label="删除"
                          title="删除"
                        >
                          <Trash2 />
                        </Button>
                      </li>
                    )}
                  </VirtualRows>
                </ul>
              )}
        </div>
      </ScrollPane>
    </div>
  )
}
