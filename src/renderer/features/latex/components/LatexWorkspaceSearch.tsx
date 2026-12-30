import { Button } from '@renderer/components/ui/Button'
import { Input } from '@renderer/components/ui/Input'
import ScrollPane from '@renderer/components/ui/ScrollPane'
import ConfirmDialog from '@renderer/components/widget/ConfirmDialog'
import {
  expandLatexReplacement,
  type LatexSearchGroup,
  type LatexSearchMatch,
  type LatexSearchRequest,
  type LatexSearchResult,
  type LatexSearchSource,
  replaceLatexMatches,
} from '@renderer/features/latex/lib/latexWorkspaceSearch'
import { cn } from '@renderer/lib/cn'
import { LatexWorkspaceSearch as skin } from '@renderer/themes/parts/latex'
import { CaseSensitive, ChevronDown, ChevronRight, RefreshCw, Regex, Replace, ReplaceAll, Undo2 } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'

/**
 * @description 工作区搜索产生的文件修改。
 */
export interface LatexSearchChange {
  /** 工作区相对路径。 */
  fileName: string
  /** 替换前的内容。 */
  before: string
  /** 替换后的内容。 */
  after: string
}

interface SearchProps {
  visible: boolean
  focusRequest: number
  revision: number
  fileNames: string[]
  readFile: (fileName: string) => Promise<string>
  getBuffer: (fileName: string) => string | undefined
  onNavigate: (fileName: string, match: LatexSearchMatch) => void
  onReplace: (changes: LatexSearchChange[], global: boolean) => Promise<void>
  onUndo: () => Promise<void>
  canUndo: boolean
  busy: boolean
}

interface SearchSnapshot {
  query: string
  regex: boolean
  matchCase: boolean
  revision: number
  refresh: number
  focusRequest: number
  fileNames: string[]
  result: LatexSearchResult
  sources: Map<string, string>
  failures: string[]
  error?: string
}

type PendingReplace = { scope: 'all' } | { scope: 'file', fileName: string }

/**
 * @description 显示 LaTeX 工作区的搜索、行内替换预览和批量操作。
 */
export default function LatexWorkspaceSearch({
  visible,
  focusRequest,
  revision,
  fileNames,
  readFile,
  getBuffer,
  onNavigate,
  onReplace,
  onUndo,
  canUndo,
  busy,
}: SearchProps) {
  const [query, setQuery] = useState('')
  const [replacement, setReplacement] = useState('')
  const [regex, setRegex] = useState(false)
  const [matchCase, setMatchCase] = useState(false)
  const [replaceExpanded, setReplaceExpanded] = useState(false)
  const [snapshot, setSnapshot] = useState<SearchSnapshot | null>(null)
  const [refresh, setRefresh] = useState(0)
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set())
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set())
  const [pendingReplace, setPendingReplace] = useState<PendingReplace | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const cacheRef = useRef<{ revision: number, refresh: number, fileNames: string[], sources: Map<string, string>, buffered: Set<string> }>({
    revision: -1,
    refresh: -1,
    fileNames: [],
    sources: new Map(),
    buffered: new Set(),
  })

  useEffect(() => {
    if (visible) {
      inputRef.current?.focus()
    }
    else {
      cacheRef.current.sources.clear()
      cacheRef.current.buffered.clear()
    }
  }, [visible, focusRequest])

  useEffect(() => {
    if (!visible)
      return
    const onFocus = () => setRefresh(value => value + 1)
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [visible])

  useEffect(() => {
    if (!visible || !query)
      return
    let cancelled = false
    let worker: Worker | undefined
    let timeout: ReturnType<typeof setTimeout> | undefined
    const publishError = (error: string) => {
      setSnapshot({
        query,
        regex,
        matchCase,
        revision,
        refresh,
        focusRequest,
        fileNames,
        result: { groups: [], truncated: false },
        sources: new Map(),
        failures: [],
        error,
      })
    }
    const debounce = setTimeout(() => {
      void (async () => {
        const cache = cacheRef.current
        if (cache.refresh !== refresh || cache.fileNames !== fileNames) {
          cache.sources.clear()
          cache.buffered.clear()
          cache.refresh = refresh
          cache.fileNames = fileNames
        }
        if (cache.revision !== revision) {
          for (const fileName of cache.sources.keys()) {
            const buffer = getBuffer(fileName)
            if (buffer !== undefined) {
              cache.sources.set(fileName, buffer)
              cache.buffered.add(fileName)
            }
            else if (cache.buffered.delete(fileName)) {
              cache.sources.delete(fileName)
            }
          }
          cache.revision = revision
        }
        const sources: LatexSearchSource[] = []
        const failures: string[] = []
        let index = 0
        const readNext = async () => {
          while (index < fileNames.length) {
            if (cancelled)
              return
            const fileName = fileNames[index++]
            try {
              const cached = cache.sources.get(fileName) ?? getBuffer(fileName) ?? await readFile(fileName)
              if (cancelled)
                return
              const buffer = getBuffer(fileName)
              const text = buffer ?? cached
              cache.sources.set(fileName, text)
              if (buffer !== undefined)
                cache.buffered.add(fileName)
              sources.push({ fileName, text })
            }
            catch {
              failures.push(fileName)
            }
          }
        }
        await Promise.all(Array.from({
          length: Math.min(8, fileNames.length),
        }, readNext))
        if (cancelled)
          return
        sources.sort((a, b) => a.fileName.localeCompare(b.fileName))
        worker = new Worker(new URL('../lib/latexWorkspaceSearchWorker.ts', import.meta.url), { type: 'module' })
        const finish = () => {
          clearTimeout(timeout)
          worker?.terminate()
        }
        worker.onmessage = ({ data }: MessageEvent<LatexSearchResult>) => {
          if (cancelled)
            return
          finish()
          setSnapshot({
            query,
            regex,
            matchCase,
            revision,
            refresh,
            focusRequest,
            fileNames,
            result: data,
            sources: new Map(sources.map(source => [source.fileName, source.text])),
            failures,
          })
          setCollapsed(new Set())
          setExpanded(new Set())
        }
        worker.onerror = () => {
          if (cancelled)
            return
          finish()
          publishError('搜索任务失败，请重试。')
        }
        timeout = setTimeout(() => {
          finish()
          publishError('搜索耗时过长，请简化正则表达式或缩小查询。')
        }, 5000)
        const request: LatexSearchRequest = { query, regex, matchCase, sources }
        worker.postMessage(request)
      })().catch((error: unknown) => {
        if (cancelled)
          return
        publishError(`搜索失败：${String((error as Error)?.message ?? error)}`)
      })
    }, 300)
    return () => {
      cancelled = true
      clearTimeout(debounce)
      clearTimeout(timeout)
      worker?.terminate()
    }
  }, [
    visible,
    query,
    regex,
    matchCase,
    revision,
    refresh,
    focusRequest,
    fileNames,
    readFile,
    getBuffer,
  ])

  const current = visible && query && snapshot && snapshot.query === query && snapshot.regex === regex
    && snapshot.matchCase === matchCase && snapshot.revision === revision
    && snapshot.refresh === refresh && snapshot.focusRequest === focusRequest && snapshot.fileNames === fileNames
    ? snapshot
    : null
  const searching = visible && !!query && !current
  const searchError = current?.error ?? (current?.result.error
    ? `正则表达式无效：${current.result.error}`
    : '')
  const groups = current?.result.groups ?? []
  const count = groups.reduce((sum, group) => sum + group.matches.length, 0)
  const canReplaceBatch = !!current && !searching && !current.result.truncated && !current.failures.length && !current.result.error

  const toggleSet = (setter: typeof setCollapsed, fileName: string) => {
    setter((previous) => {
      const next = new Set(previous)
      if (next.has(fileName))
        next.delete(fileName)
      else next.add(fileName)
      return next
    })
  }

  const replace = async (selected: { group: LatexSearchGroup, matches: LatexSearchMatch[] }[], global: boolean) => {
    if (!current || busy || searching)
      return
    const changes: LatexSearchChange[] = []
    for (const { group, matches } of selected) {
      const before = current.sources.get(group.fileName)
      if (before === undefined)
        continue
      const after = replaceLatexMatches(before, matches, replacement, current.regex)
      if (before !== after)
        changes.push({ fileName: group.fileName, before, after })
    }
    setPendingReplace(null)
    if (changes.length) {
      await onReplace(changes, global)
      setRefresh(value => value + 1)
    }
  }

  const confirmReplace = () => {
    if (!pendingReplace || !canReplaceBatch)
      return
    const selected = pendingReplace.scope === 'all'
      ? groups
      : groups.filter(group => group.fileName === pendingReplace.fileName)
    void replace(selected.map(group => ({ group, matches: group.matches })), pendingReplace.scope === 'all')
  }

  if (!visible)
    return null

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className={cn('flex flex-none flex-col', skin.container)}>
        <div className={cn('flex items-center', skin.container2)}>
          <Button type="button" variant="ghost" size="icon-xs" title={replaceExpanded ? '收起替换' : '展开替换'} aria-label={replaceExpanded ? '收起替换' : '展开替换'} onClick={() => setReplaceExpanded(value => !value)}>
            {replaceExpanded
              ? <ChevronDown />
              : <ChevronRight />}
          </Button>
          <div className="relative min-w-0 flex-1">
            <Input ref={inputRef} value={query} onChange={event => setQuery(event.target.value)} placeholder="搜索源码" aria-label="搜索源码" className={cn('h-7', skin.Input)} />
            <div className="absolute top-0.5 right-0.5 flex">
              <Button type="button" variant="ghost" size="icon-xs" aria-label="区分大小写" title="区分大小写" aria-pressed={matchCase} className={cn(matchCase && skin.ButtonBgAccent)} onClick={() => setMatchCase(value => !value)}><CaseSensitive /></Button>
              <Button type="button" variant="ghost" size="icon-xs" aria-label="使用正则表达式" title="使用正则表达式" aria-pressed={regex} className={cn(regex && skin.ButtonBgAccent)} onClick={() => setRegex(value => !value)}><Regex /></Button>
            </div>
          </div>
        </div>
        {replaceExpanded
          ? (
              <div className={cn('flex items-center', skin.container3)}>
                <Input value={replacement} onChange={event => setReplacement(event.target.value)} placeholder="替换为" aria-label="替换为" className={cn('h-7', skin.Input2)} />
                <Button type="button" variant="ghost" size="icon-xs" title="替换全部" aria-label="替换全部" disabled={!canReplaceBatch || !count || busy} onClick={() => setPendingReplace({ scope: 'all' })}><ReplaceAll /></Button>
              </div>
            )
          : null}
        <div className={cn('flex items-center justify-between', skin.secondary)}>
          <span className="min-w-0">
            {searching
              ? '搜索中…'
              : query && current
                ? `${groups.length} 个文件，${count} 处匹配`
                : query ? '' : '输入关键词搜索'}
            {current?.result.truncated ? '（结果已截断）' : ''}
          </span>
          <div className="flex shrink-0">
            <Button type="button" variant="ghost" size="icon-xs" title="刷新搜索" aria-label="刷新搜索" onClick={() => setRefresh(value => value + 1)}><RefreshCw /></Button>
            <Button type="button" variant="ghost" size="icon-xs" title="撤销上次全局替换" aria-label="撤销上次全局替换" disabled={!canUndo || busy} onClick={() => { void onUndo().then(() => setRefresh(value => value + 1)) }}><Undo2 /></Button>
          </div>
        </div>
        {searchError
          ? <p className={cn('break-all', skin.danger)}>{searchError}</p>
          : null}
        {current?.failures.length
          ? (
              <p className={cn('break-all', skin.danger)}>
                读取失败：
                {current.failures.join('、')}
                。批量替换已禁用。
              </p>
            )
          : null}
        {current?.result.truncated
          ? <p className={skin.secondary2}>请缩小查询范围后进行批量替换。</p>
          : null}
      </div>
      <ScrollPane className="min-h-0 flex-1">
        {groups.map((group) => {
          const isCollapsed = collapsed.has(group.fileName)
          const showAll = expanded.has(group.fileName)
          const text = current?.sources.get(group.fileName) ?? ''
          return (
            <div key={group.fileName} className={skin.divBorderT}>
              <div className={cn('group flex items-center', skin.container4)}>
                <Button type="button" variant="ghost" size="icon-xs" aria-label={isCollapsed ? '展开文件' : '折叠文件'} onClick={() => toggleSet(setCollapsed, group.fileName)}>
                  {isCollapsed
                    ? <ChevronRight />
                    : <ChevronDown />}
                </Button>
                <button type="button" className={cn('min-w-0 flex-1 text-left', skin.button)} title={group.fileName} onClick={() => toggleSet(setCollapsed, group.fileName)}>{group.fileName}</button>
                {replaceExpanded
                  ? <Button type="button" variant="ghost" size="icon-xs" title="替换此文件" aria-label={`替换 ${group.fileName}`} disabled={!canReplaceBatch || busy} onClick={() => setPendingReplace({ scope: 'file', fileName: group.fileName })}><ReplaceAll /></Button>
                  : null}
                <span className={skin.label}>{group.matches.length}</span>
              </div>
              {!isCollapsed
                ? (
                    <div className={skin.pb1}>
                      {(showAll
                        ? group.matches
                        : group.matches.slice(0, 200)).map(match => (
                        <div key={match.start} className={cn('group/row flex min-w-0 items-center', skin.action)}>
                          <button type="button" className={cn('flex min-w-0 flex-1 items-center overflow-hidden text-left whitespace-pre', skin.secondary3)} title={`第 ${match.lineNumber} 行`} onClick={() => onNavigate(group.fileName, match)}>
                            <span className={cn('shrink-0', skin.hint)}>{match.lineNumber}</span>
                            <span className="min-w-0 overflow-hidden">
                              {match.prefix.length > 24
                                ? `…${match.prefix.slice(-24)}`
                                : match.prefix}
                            </span>
                            <span className={cn(`max-w-[55%] shrink-0 ${skin.label2}`, replaceExpanded ? skin.spanBgRed500 : skin.spanBgAccent)}>{match.preview || '∅'}</span>
                            {replaceExpanded
                              ? <span className={cn('max-w-[40%] shrink-0', skin.label3)}>{expandLatexReplacement(text, match, replacement, regex).replace(/\r?\n/g, ' ↵ ') || '∅'}</span>
                              : null}
                            <span className="min-w-0 overflow-hidden">{match.suffix}</span>
                          </button>
                          {replaceExpanded
                            ? (
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="icon-xs"
                                  title="替换此处"
                                  aria-label="替换此处"
                                  disabled={busy || searching}
                                  onClick={() => {
                                    void replace([
                                      {
                                        group,
                                        matches: [match],
                                      },
                                    ], false)
                                  }}
                                >
                                  <Replace />
                                </Button>
                              )
                            : null}
                        </div>
                      ))}
                      {group.matches.length > 200 && !showAll
                        ? (
                            <button type="button" className={skin.accent} onClick={() => toggleSet(setExpanded, group.fileName)}>
                              显示其余
                              {group.matches.length - 200}
                              {' '}
                              处
                            </button>
                          )
                        : null}
                    </div>
                  )
                : null}
            </div>
          )
        })}
      </ScrollPane>
      {pendingReplace
        ? (
            <ConfirmDialog title="确认替换？" confirmText="替换" busy={busy} onCancel={() => setPendingReplace(null)} onConfirm={confirmReplace}>
              <p className={skin.secondary4}>
                {pendingReplace.scope === 'all'
                  ? '替换整个工作区中的匹配。'
                  : `替换 ${pendingReplace.fileName} 中的匹配。`}
                请确认行内预览中的替换内容。
              </p>
            </ConfirmDialog>
          )
        : null}
    </div>
  )
}
