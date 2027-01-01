/**
 * @description 词句收藏页：个人收藏的单词/短语（原文 + 释义），支持搜索、编辑释义、删除、手动新建。
 */

import { TitlebarControlsSlot } from '@renderer/app/components/TitlebarControls'
import { useApp } from '@renderer/app/hooks/useApp'
import { Button } from '@renderer/components/ui/Button'
import ButtonGroup from '@renderer/components/ui/ButtonGroup'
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
import { Wordbook as skin } from '@renderer/themes/parts/wordbook'
import { OVERLAY_Z } from '@renderer/themes/shared/overlayZ'
import Surface from '@renderer/themes/Surface'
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
        'field-sizing-content min-h-0 wrap-anywhere select-text',
        skin.Textarea,
        inPreview ? skin.Textarea2 : skin.Textarea3,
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
        className={cn('workspace-bar relative z-40 flex min-h-11 flex-none items-center', skin.workspaceBar)}
        data-drag-region
      >
        <ButtonGroup size="sm" aria-label="单词本操作" className={cn('wordbook-actions flex-none [-webkit-app-region:no-drag]', skin.container)}>
          <Surface variant="toolbar" />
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
                className={cn(layout === value && skin.action)}
                onClick={() => switchLayout(value)}
              >
                <Icon />
              </Button>
            )
          })}
        </ButtonGroup>
        <SearchField
          className="max-w-48 min-w-0 flex-1 [-webkit-app-region:no-drag]"
          value={q}
          onChange={e => setQ(e.target.value)}
          placeholder="搜索词或释义…"
        />
        <div
          ref={createRef}
          className="wordbook-create relative flex-none [-webkit-app-region:no-drag]"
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
            className={cn(creating && skin.accent)}
          >
            <Surface variant="toolbar" />
            <Plus />
          </Button>
          {creating && (
            <div className={cn('absolute top-8.5 left-0 z-30 flex w-74 flex-col', skin.container2)}>
              <Surface variant="popover" />
              <label className={cn('flex flex-col', skin.label)}>
                <span className={skin.hint}>单词或短语</span>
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
              <label className={cn('flex flex-col', skin.label)}>
                <span className={skin.hint}>释义</span>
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
              <div className={cn('flex justify-end', skin.container3)}>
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
          : skin.container4}
        >
          {filtered.length === 0
            ? (
                <div className={cn('text-center', skin.hint2)}>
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
                          className={cn('group grid grid-cols-[minmax(0,1fr)_1.5rem] items-start', skin.li)}
                        >
                          <div className="min-w-0">
                            <div className={cn('wrap-break-word select-text', skin.heading)}>
                              {it.text}
                            </div>
                            {renderMeaning(it)}
                          </div>
                          <Button
                            variant="ghost"
                            type="button"
                            size="icon-xs"
                            className={skin.action2}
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
            <div className={cn('flex flex-none items-center justify-between', skin.container5)}>
              <span className={skin.secondary}>词句详情</span>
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
            <div className={cn('min-h-0 overflow-y-auto', skin.pb5)}>
              <div className={cn('wrap-anywhere whitespace-pre-wrap select-text', skin.heading2)}>
                {preview.text}
              </div>
              <div className={skin.divBorderT}>
                {renderMeaning(preview, true)}
              </div>
            </div>
          </ModalShell>
        )}
      </ModalPresence>
    </>
  )
}
