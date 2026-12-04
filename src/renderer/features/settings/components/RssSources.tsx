import type { Feed } from '@shared/types'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  ChevronDown,
  Loader,
  Plus,
  Rss as RssIcon,
  Trash2,
} from 'lucide-react'
// 设置页「订阅源」面板：自定义 feed 添加、源清单（启停 / 展开编辑名称与地址 / 删除）。
import { useState } from 'react'
import toast from 'react-hot-toast'
import { useApp } from '@/app/hooks/useApp'
import { Button } from '@/components/ui/Button'
import SectionCard from '@/components/ui/SectionCard'
import Select from '@/components/ui/Select'
import Switch from '@/components/ui/Switch'
import {
  intervalHoursOf,
  REFRESH_TIERS,
  useRssRefreshPref,
} from '@/features/rss'
import { useIpcEvents } from '@/hooks/useIpcEvents'
import { cn } from '@/lib/cn'
import { saveSetting } from '@/lib/settings'
import { FIELD_CLS } from '@/styles/formField'
import { GroupCaption } from '../ui'

export default function RssSources() {
  const qc = useQueryClient()
  const { settings } = useApp()
  const feedsQuery = useQuery({
    queryKey: ['rss-feeds'],
    queryFn: () => window.api.rssListFeeds(),
  })
  const feeds = feedsQuery.data?.feeds ?? []
  const intervals = useRssRefreshPref(s => s.intervals)
  const setHours = useRssRefreshPref(s => s.setHours)
  const removeFeed = useRssRefreshPref(s => s.removeFeed)
  const [url, setUrl] = useState('')
  const [title, setTitle] = useState('')
  const [adding, setAdding] = useState(false)
  // 源行编辑态：展开集合 / 草稿（名称+地址）/ 保存中的源 / 待确认删除的源
  const [openIds, setOpenIds] = useState<Record<string, boolean>>({})
  const [drafts, setDrafts] = useState<
    Record<string, { title: string, url: string }>
  >({})
  const [savingId, setSavingId] = useState<string | null>(null)
  const [confirmId, setConfirmId] = useState<string | null>(null)

  // 内容过滤：settings.rssFilter = { regexes[] }；正则非空且有效即自动生效，textarea 草稿为 null 时回落到已存值
  const rssFilterRaw = settings.rssFilter as { regexes?: unknown } | undefined
  const rawRegexes = rssFilterRaw?.regexes
  const filterRegexes = Array.isArray(rawRegexes)
    ? (rawRegexes as unknown[]).filter(
        (x): x is string => typeof x === 'string',
      )
    : []
  const [regexText, setRegexText] = useState<string | null>(null)

  /** 保存过滤正则并失效源/条目/未读相关查询 */
  const saveFilter = (next: { regexes: string[] }) => {
    void saveSetting({ rssFilter: next }).then((ok) => {
      if (!ok)
        return
      void qc.invalidateQueries({
        queryKey: ['config'],
      })
      void qc.invalidateQueries({
        queryKey: ['rss-feeds'],
      })
      void qc.invalidateQueries({
        queryKey: ['rss-items'],
      })
    })
  }

  /** 提交正则文本：按行去空后与已存值比对，变化才落库，随后清草稿回落已存值 */
  const commitRegexText = () => {
    if (regexText === null)
      return
    const lines = regexText
      .split('\n')
      .map(s => s.trim())
      .filter(Boolean)
    setRegexText(null)
    const same
      = lines.length === filterRegexes.length
        && lines.every((v, i) => v === filterRegexes[i])
    if (!same)
      saveFilter({ regexes: lines })
  }

  // 后台导入进度（按源 id）；完成后失效重取源/条目并提示失败
  const [progress, setProgress] = useState<
    Record<
      string,
      { loaded: number, total: number | null, done: boolean, error?: string }
    >
  >({})
  useIpcEvents(() => [
    window.api.on('rss-import-progress', (e) => {
      const p = e.payload as {
        feedId?: string
        loaded: number
        total: number | null
        done: boolean
        error?: string
      }
      if (!p?.feedId)
        return
      const feedId = p.feedId
      setProgress(m => ({
        ...m,
        [feedId]: {
          loaded: p.loaded,
          total: p.total,
          done: p.done,
          error: p.error,
        },
      }))
      if (p.done) {
        void qc.invalidateQueries({
          queryKey: ['rss-feeds'],
        })
        void qc.invalidateQueries({
          queryKey: ['rss-items'],
        })
        if (p.error)
          toast.error(`导入失败：${p.error}`)
      }
    }),
  ])

  const invalidate = () => {
    void qc.invalidateQueries({
      queryKey: ['rss-feeds'],
    })
    void qc.invalidateQueries({
      queryKey: ['rss-items'],
    })
  }

  const add = async (targetUrl: string, targetTitle: string) => {
    const u = targetUrl.trim()
    const t = targetTitle.trim()
    if (!u)
      return
    if (!t) {
      toast.error('名称不能为空')
      return
    }
    setAdding(true)
    try {
      const r = await window.api.rssAddFeed(u, t)
      if (r.error) {
        toast.error(r.error)
      }
      else if (r.existed) {
        toast('该地址已在订阅列表中')
      }
      else {
        setUrl('')
        setTitle('')
        invalidate()
        toast.success('已添加订阅源')
      }
    }
    catch (e) {
      toast.error(`添加失败：${String((e as Error)?.message ?? e)}`)
    }
    finally {
      setAdding(false)
    }
  }

  const toggle = async (f: Feed) => {
    try {
      const r = await window.api.rssUpdateFeed(f.id, { enabled: !f.enabled })
      if (r.error)
        toast.error(r.error)
      invalidate()
    }
    catch (e) {
      toast.error(`操作失败：${String((e as Error)?.message ?? e)}`)
    }
  }

  /** 行草稿：未编辑时回落源现值 */
  const draftOf = (f: Feed) => drafts[f.id] ?? { title: f.title, url: f.url }
  const setDraft = (f: Feed, patch: Partial<{ title: string, url: string }>) =>
    setDrafts(m => ({
      ...m,
      [f.id]: {
        ...draftOf(f),
        ...patch,
      },
    }))

  /** 保存：名称必填；仅名称变了只改名，地址变了交给后端试拉校验并重拉条目 */
  const save = async (f: Feed) => {
    const d = draftOf(f)
    const nextTitle = d.title.trim()
    const nextUrl = d.url.trim()
    if (!nextTitle) {
      toast.error('名称不能为空')
      return
    }
    const patch: { title?: string, url?: string } = {}
    if (nextTitle !== f.title)
      patch.title = nextTitle
    if (nextUrl !== f.url)
      patch.url = nextUrl
    if (Object.keys(patch).length === 0)
      return
    setSavingId(f.id)
    try {
      const r = await window.api.rssUpdateFeed(f.id, patch)
      if (r.error) {
        toast.error(r.error)
      }
      else {
        setDrafts((m) => {
          const n = { ...m }
          delete n[f.id]
          return n
        })
        invalidate()
        toast.success('已保存')
      }
    }
    catch (e) {
      toast.error(`保存失败：${String((e as Error)?.message ?? e)}`)
    }
    finally {
      setSavingId(null)
    }
  }

  const remove = async (f: Feed) => {
    try {
      await window.api.rssDeleteFeed(f.id)
      removeFeed(f.id)
      setConfirmId(null)
      setOpenIds((m) => {
        const n = { ...m }
        delete n[f.id]
        return n
      })
      setDrafts((m) => {
        const n = { ...m }
        delete n[f.id]
        return n
      })
      invalidate()
      toast.success('已删除订阅源')
    }
    catch (e) {
      toast.error(`删除失败：${String((e as Error)?.message ?? e)}`)
    }
  }

  return (
    <>
      <GroupCaption>订阅源</GroupCaption>
      <SectionCard>
        {/* 自定义 feed 添加 */}
        <div className="flex flex-wrap items-center gap-2 py-3">
          <input
            className={cn(FIELD_CLS, ' min-w-[16rem] flex-1')}
            placeholder="RSS/Atom feed 地址（https://…）"
            value={url}
            onChange={e => setUrl(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter')
                void add(url, title)
            }}
            aria-label="feed 地址"
          />
          <input
            className={cn(FIELD_CLS, 'w-[9rem]')}
            placeholder="名称（必填）"
            value={title}
            onChange={e => setTitle(e.target.value)}
            aria-label="feed 名称"
          />
          <Button
            variant="ghost"
            type="button"
            disabled={adding || !url.trim() || !title.trim()}
            aria-busy={adding}
            aria-label={adding ? '添加中' : '添加订阅源'}
            title="添加订阅源"
            onClick={() => void add(url, title)}
            className={cn(
              'flex h-8 w-8 flex-none items-center justify-center rounded-md border-0 bg-accent text-white ',
              adding
                ? 'cursor-default'
                : 'cursor-pointer disabled:cursor-default disabled:opacity-50',
            )}
          >
            {adding
              ? (
                  <Loader size={14} className="animate-spin" />
                )
              : (
                  <Plus size={15} />
                )}
          </Button>
        </div>

        {/* 源清单 */}
        <div className="border-t border-hairline">
          {feeds.length === 0
            ? (
                <div className="py-6 text-center text-sm text-faint">
                  暂无订阅源
                </div>
              )
            : (
                feeds.map((f) => {
                  const open = !!openIds[f.id]
                  const d = draftOf(f)
                  const dirty
                    = d.title.trim() !== f.title || d.url.trim() !== f.url
                  const saving = savingId === f.id
                  return (
                    <div
                      key={f.id}
                      className="border-b border-hairline py-3 last:border-b-0"
                    >
                      <div className="flex items-center gap-2.5">
                        <RssIcon size={16} className="flex-none text-faint" />
                        <span className="min-w-0 flex-1 truncate text-md text-text">
                          {f.title}
                        </span>
                        {(() => {
                          const pg = progress[f.id]
                          if (!pg || pg.done)
                            return null
                          const pct
                            = pg.total && pg.total > 0
                              ? `${Math.min(100, Math.round((pg.loaded / pg.total) * 100))}%`
                              : `${Math.round(pg.loaded / 1024)}KB`
                          return (
                            <span className="flex-none text-xs tabular-nums text-faint">
                              导入中
                              {' '}
                              {pct}
                            </span>
                          )
                        })()}
                        <div className="ml-auto flex flex-none items-center">
                          <span className="flex w-11 items-center justify-center">
                            <Switch
                              checked={f.enabled}
                              label={`${f.title} 启用`}
                              onChange={() => void toggle(f)}
                            />
                          </span>
                          <span className="flex w-7 items-center justify-center">
                            <Button
                              type="button"
                              aria-expanded={open}
                              aria-label={`${f.title} 详情`}
                              onClick={() => {
                                setOpenIds(m => ({ ...m, [f.id]: !m[f.id] }))
                                if (confirmId === f.id)
                                  setConfirmId(null)
                              }}
                              variant="ghost"
                              size="icon-sm"
                              className="flex-none"
                            >
                              <ChevronDown
                                size={15}
                                className={cn(
                                  'transition-transform duration-150',
                                  open && 'rotate-180',
                                )}
                              />
                            </Button>
                          </span>
                        </div>
                      </div>

                      {f.lastError
                        ? (
                            <div className="mt-1 truncate text-xs text-danger-text">
                              上次刷新失败：
                              {f.lastError}
                            </div>
                          )
                        : null}

                      {open
                        ? (
                            <div className="mt-2 rounded-md bg-panel-soft px-3 pb-2.5 pt-2.5">
                              <input
                                className={cn(FIELD_CLS, ' w-full')}
                                placeholder="名称"
                                value={d.title}
                                onChange={e => setDraft(f, { title: e.target.value })}
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter')
                                    void save(f)
                                }}
                                aria-label="订阅源名称"
                              />
                              <input
                                className={cn(FIELD_CLS, ' mt-2 w-full')}
                                placeholder="RSS/Atom feed 地址（https://…）"
                                value={d.url}
                                onChange={e => setDraft(f, { url: e.target.value })}
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter')
                                    void save(f)
                                }}
                                aria-label="feed 地址"
                              />
                              <div className="mt-2.5 flex items-center gap-2">
                                {confirmId === f.id
                                  ? (
                                      <>
                                        <Button
                                          variant="destructive"
                                          type="button"
                                          onClick={() => void remove(f)}
                                          className="flex h-7 cursor-pointer items-center rounded-md border-0 bg-danger px-2.5 text-sm text-white hover:bg-danger-hover"
                                        >
                                          确认删除
                                        </Button>
                                        <Button
                                          variant="ghost"
                                          type="button"
                                          onClick={() => setConfirmId(null)}
                                          className="flex h-7 cursor-pointer items-center rounded-md border-0 bg-transparent px-2 text-sm text-muted hover:bg-hover hover:text-text"
                                        >
                                          取消
                                        </Button>
                                      </>
                                    )
                                  : (
                                      <Button
                                        variant="destructive"
                                        type="button"
                                        onClick={() => setConfirmId(f.id)}
                                        className="flex h-7 cursor-pointer items-center gap-1 rounded-md border-0 bg-transparent px-1.5 text-sm text-faint hover:bg-danger-soft hover:text-danger-text"
                                      >
                                        <Trash2 size={13} />
                                        删除
                                      </Button>
                                    )}
                                <div className="ml-auto flex items-center gap-2">
                                  <span className="flex-none text-sm text-muted">
                                    自动刷新
                                  </span>
                                  <div className="w-28">
                                    <Select
                                      value={String(intervalHoursOf(intervals, f.id))}
                                      options={REFRESH_TIERS.map(t => ({
                                        value: String(t.hours),
                                        label: t.label,
                                      }))}
                                      onChange={v => setHours(f.id, Number(v))}
                                      ariaLabel={`${f.title} 自动刷新间隔`}
                                    />
                                  </div>
                                  <Button
                                    variant="ghost"
                                    type="button"
                                    disabled={!dirty || saving}
                                    onClick={() => void save(f)}
                                    className="flex h-7 items-center gap-1 rounded-md border-0 bg-accent px-3 text-sm text-white disabled:cursor-default disabled:opacity-50"
                                  >
                                    {saving
                                      ? (
                                          <Loader size={13} className="animate-spin" />
                                        )
                                      : null}
                                    {saving ? '保存中…' : '保存'}
                                  </Button>
                                </div>
                              </div>
                            </div>
                          )
                        : null}
                    </div>
                  )
                })
              )}
        </div>
      </SectionCard>

      <GroupCaption>内容过滤</GroupCaption>
      <SectionCard>
        <div className="py-3">
          <p className="text-sm leading-[1.6] text-muted">
            填写有效正则后自动生效，命中标题或摘要的条目会从列表中隐藏。
          </p>
          <textarea
            className="mt-2 min-h-[5.5rem] w-full resize-y rounded-md border border-chipborder bg-panel px-2.5 py-2 font-mono text-sm leading-[1.6] text-text outline-none transition-colors placeholder:text-faint hover:border-accent-line focus:border-accent"
            placeholder={'每行一条正则，例如：\\bsponsored\\b'}
            value={regexText ?? filterRegexes.join('\n')}
            onChange={e => setRegexText(e.target.value)}
            onBlur={commitRegexText}
            aria-label="内容过滤正则"
            spellCheck={false}
          />
          <p className="mt-1.5 text-xs text-faint">
            每行一条 · 不区分大小写 · 无效行会被忽略
          </p>
        </div>
      </SectionCard>
    </>
  )
}
