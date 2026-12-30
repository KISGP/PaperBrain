/**
 * @description 词句收藏页：个人收藏的单词/短语（原文 + 释义），支持搜索、编辑释义、删除、手动新建。
 */

import { TitlebarControlsSlot } from '@renderer/app/components/TitlebarControls'
import { useApp } from '@renderer/app/hooks/useApp'
import { Button } from '@renderer/components/ui/Button'
import { Input } from '@renderer/components/ui/Input'
import ModalShell, { ModalPresence } from '@renderer/components/ui/ModalShell'
import ScrollPane from '@renderer/components/ui/ScrollPane'
import { SearchField } from '@renderer/components/ui/SearchField'
import { Textarea } from '@renderer/components/ui/Textarea'
import { VirtualRows } from '@renderer/components/widget/VirtualRows'
import WordbookGrid from '@renderer/features/wordbook/components/WordbookGrid'
import { addWordbookEntry } from '@renderer/features/wordbook/lib/addEntry'
import { useIpcEvents } from '@renderer/hooks/useIpcEvents'
import { cn } from '@renderer/lib/cn'
import { saveSetting } from '@renderer/lib/settings'
import { useDismiss } from '@renderer/lib/useDismiss'
import { OVERLAY_Z } from '@renderer/styles/overlayZ'
import { normalizeWordbookLayout, WORDBOOK_LAYOUT, type WordbookLayout } from '@shared/lib/settingsMeta'
import { type WordbookEntry } from '@shared/types'
import { Grid2X2, List, Plus, Trash2, X } from 'lucide-react'
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import toast from 'react-hot-toast'

const layoutIcons = { list: List, grid: Grid2X2 }

/**
 * 词句收藏视图。
 *
 * @description 单列直接编辑释义，网格在全文弹层中编辑，两种布局共享搜索与收藏数据。
 * @remarks 数据经 window.api 的 wordbook_* 命令读写；新增去重在主进程按文本判定。
 * 新建入口开出浮层表单，点击浮层外部、按 Esc 或「取消」关闭并清空草稿。
 */
export default function Wordbook() {
  const { settings } = useApp()
  const layout = normalizeWordbookLayout(settings.wordbookLayout)
  const [switching, setSwitching] = useState(false)
  const [entries, setEntries] = useState<WordbookEntry[]>([])
  const [q, setQ] = useState('')
  const [creating, setCreating] = useState(false)
  const [newText, setNewText] = useState('')
  const [newMeaning, setNewMeaning] = useState('')
  const [editId, setEditId] = useState<string | null>(null)
  const [meaningDraft, setMeaningDraft] = useState('')
  const [previewId, setPreviewId] = useState<string | null>(null)
  const [viewport, setViewport] = useState<HTMLDivElement | null>(null)
  const preview = previewId === null
    ? undefined
    : entries.find(entry => entry.id === previewId)
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const createRef = useRef<HTMLDivElement | null>(null)
  const pendingSaveRef = useRef<Promise<boolean> | null>(null)

  const reload = useCallback(async () => {
    try {
      const res = await window.api.wordbookList()
      setEntries(res.entries)
      const retainId = (id: string | null) => id && res.entries.some(entry => entry.id === id)
        ? id
        : null
      setEditId(retainId)
      setPreviewId(retainId)
    }
    catch (e) {
      toast.error(String((e as Error)?.message || e))
    }
  }, [])
  useIpcEvents(() => {
    void reload()
    // 阅读窗划词收藏等他窗写入经 wordbook-changed 广播，本页自动重取保持同步。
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

  // 点击其他控件时，失焦保存先于点击触发。失败时保留原编辑器和草稿。
  const afterEdit = (action: () => void) => {
    if (!editId) {
      action()
      return
    }
    void pendingSaveRef.current?.then((saved) => {
      if (saved)
        action()
    })
  }

  const switchLayout = (value: WordbookLayout) => {
    if (switching || layout === value)
      return
    afterEdit(() => {
      setSwitching(true)
      void saveSetting({ wordbookLayout: value }).finally(() => setSwitching(false))
    })
  }

  const openPreview = useCallback((id: string, trigger: HTMLButtonElement) => {
    triggerRef.current = trigger
    setPreviewId(id)
  }, [])

  useLayoutEffect(() => {
    if (previewId === null) {
      triggerRef.current?.focus({ preventScroll: true })
      triggerRef.current = null
    }
  }, [previewId])

  const closePreview = () => afterEdit(() => setPreviewId(null))

  const add = async () => {
    const text = newText.trim()
    if (!text)
      return
    if (await addWordbookEntry(text, newMeaning.trim())) {
      closeCreate()
      await reload()
    }
  }

  const saveMeaning = async (id: string, value: string) => {
    try {
      const res = await window.api.wordbookUpdate(id, value.trim())
      if (!res.ok)
        throw new Error(res.error || '释义保存失败')
      await reload()
      setEditId(current => current === id
        ? null
        : current)
      return true
    }
    catch (e) {
      toast.error(String((e as Error)?.message || e))
      return false
    }
  }

  const renderMeaning = (entry: WordbookEntry, inPreview = false) => (
    <Textarea
      aria-label="释义"
      size="bare"
      rows={1}
      placeholder="（无释义，点击添加）"
      className={cn(
        'field-sizing-content min-h-0 rounded-none p-0 leading-[1.55] wrap-anywhere text-muted select-text',
        inPreview ? 'text-base' : 'mt-0.5 text-sm',
      )}
      value={editId === entry.id
        ? meaningDraft
        : entry.meaning}
      readOnly={editId !== null && editId !== entry.id}
      onChange={(event) => {
        setEditId(entry.id)
        setMeaningDraft(event.target.value)
      }}
      onBlur={(event) => {
        const field = event.currentTarget
        if (editId !== entry.id || pendingSaveRef.current)
          return
        if (field.value === entry.meaning) {
          setEditId(null)
          return
        }
        // 失焦保存期间保留当前草稿，失败时回到原位置继续编辑。
        field.readOnly = true
        pendingSaveRef.current = saveMeaning(entry.id, field.value)
        void pendingSaveRef.current.then((saved) => {
          pendingSaveRef.current = null
          field.readOnly = false
          if (!saved)
            field.focus()
        })
      }}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229)
          return
        if (event.key === 'Enter' && !event.shiftKey) {
          event.preventDefault()
          event.currentTarget.blur()
        }
        if (event.key === 'Escape') {
          event.stopPropagation()
          if (!pendingSaveRef.current) {
            event.currentTarget.value = entry.meaning
            event.currentTarget.blur()
          }
        }
      }}
    />
  )

  const del = useCallback(async (id: string) => {
    try {
      const res = await window.api.wordbookDelete(id)
      if (!res.ok)
        throw new Error(res.error || '删除失败')
      await reload()
    }
    catch (e) {
      toast.error(String((e as Error)?.message || e))
    }
  }, [reload])

  const content = (
    <div className="flex h-full flex-col overflow-hidden" inert={!!preview}>
      <div
        className="relative z-40 flex min-h-11 flex-none items-center gap-2 border-b border-hairline py-2 pr-titlebar-reserve pl-3.5"
        data-drag-region
      >
        <div className="flex flex-none items-center gap-0.5 [-webkit-app-region:no-drag]">
          {WORDBOOK_LAYOUT.options.map(({ value, label }) => {
            const Icon = layoutIcons[value]
            return (
              <Button
                key={value}
                variant="ghost"
                type="button"
                size="icon-sm"
                title={`${label}布局`}
                aria-label={`${label}布局`}
                aria-pressed={layout === value}
                className={cn(layout === value && 'bg-hover text-text')}
                onClick={() => switchLayout(value)}
              >
                <Icon />
              </Button>
            )
          })}
        </div>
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
      <ScrollPane key={layout} className="min-h-0 flex-1" viewportRef={setViewport}>
        <div className={layout === 'grid'
          ? undefined
          : 'px-2.5 py-1.5'}
        >
          {filtered.length === 0
            ? (
                <div className="py-16 text-center text-base text-faint">
                  {entries.length === 0
                    ? '还没有收藏。'
                    : '没有匹配的条目。'}
                </div>
              )
            : layout === 'grid'
              ? viewport && <WordbookGrid viewport={viewport} entries={filtered} previewId={previewId} onOpen={openPreview} onDelete={del} />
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
                            {renderMeaning(it)}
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

  return (
    <>
      {content}
      <ModalPresence>
        {preview && (
          <ModalShell
            z={OVERLAY_Z.modal}
            ariaLabel="词句详情"
            onDismiss={closePreview}
            dismissOnBackdrop={!editId}
            escClose
            panelClassName="flex max-h-[85vh] w-[32rem] flex-col"
          >
            <div className="flex flex-none items-center justify-between pt-3 pr-3 pl-5">
              <span className="text-sm text-muted">词句详情</span>
              <Button
                autoFocus
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label="关闭"
                title="关闭"
                onClick={closePreview}
              >
                <X />
              </Button>
            </div>
            <div className="min-h-0 overflow-y-auto px-5 pt-2 pb-5">
              <div className="text-lg leading-relaxed font-semibold wrap-anywhere whitespace-pre-wrap text-text select-text">
                {preview.text}
              </div>
              <div className="mt-4 border-t border-hairline pt-4">
                {renderMeaning(preview, true)}
              </div>
            </div>
          </ModalShell>
        )}
      </ModalPresence>
    </>
  )
}
