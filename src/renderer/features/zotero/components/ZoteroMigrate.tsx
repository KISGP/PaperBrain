/**
 * @description Zotero 只读扫描、逐篇选择与导入面板。双栏结构：左侧数据目录与文献列表（勾选、重复徽标），
 * 右侧常驻卡片承载选中文献的重复处理方式与字段取舍、附件选择、已选统计与唯一导入入口。
 */

import { Button } from '@renderer/components/ui/Button'
import Checkbox from '@renderer/components/ui/Checkbox'
import FileIcon from '@renderer/components/ui/FileIcon'
import Radio from '@renderer/components/ui/Radio'
import Segmented from '@renderer/components/ui/Segmented'
import Select from '@renderer/components/ui/Select'
import { cn } from '@renderer/lib/cn'
import { useProjectProgress } from '@renderer/store/projectProgress'
import { fmtBytes } from '@shared/lib/fmtBytes'
import { authorsSummary } from '@shared/lib/paperOrder'
import { ZOTERO_MERGE_FIELDS } from '@shared/zotero'
import {
  CheckSquare,
  ChevronDown,
  ChevronRight,
  Download,
  Folder,
  FolderOpen,
  RefreshCw,
  RotateCcw,
} from 'lucide-react'
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import toast from 'react-hot-toast'

type ZoteroScan = Awaited<ReturnType<typeof window.api.zoteroScan>>
type ZoteroPaper = ZoteroScan['papers'][number]
interface TreeNode {
  name: string
  path: string
  file?: { path: string, size: number }
  children: TreeNode[]
}
const FIELD_LABELS: Record<(typeof ZOTERO_MERGE_FIELDS)[number], string> = {
  title: '标题',
  authors: '作者',
  year: '年份',
  month: '月份',
  venue: '出处',
  abstract: '摘要',
  doi: 'DOI',
  url: '网址',
  volume: '卷',
  issue: '期',
  pages: '页码',
}

function toTree(files: ZoteroPaper['attachments']): TreeNode[] {
  const root: TreeNode = { name: '', path: '', children: [] }
  const folders = new Map<string, TreeNode>([
    ['', root],
  ])
  for (const file of files) {
    const parts = file.path.split(/[\\/]/).filter(Boolean)
    let parent = root
    let prefix = ''
    parts.forEach((part, index) => {
      prefix = prefix
        ? `${prefix}/${part}`
        : part
      if (index === parts.length - 1) {
        parent.children.push({
          name: part,
          path: file.path,
          file,
          children: [],
        })
      }
      else {
        let folder = folders.get(prefix)
        if (!folder) {
          folder = { name: part, path: prefix, children: [] }
          folders.set(prefix, folder)
          parent.children.push(folder)
        }
        parent = folder
      }
    })
  }
  const sort = (node: TreeNode): void => {
    node.children.sort(
      (a, b) =>
        Number(Boolean(a.file)) - Number(Boolean(b.file))
        || a.name.localeCompare(b.name, 'zh-CN', { numeric: true }),
    )
    node.children.forEach(sort)
  }
  sort(root)
  return root.children
}

function displayValue(value: unknown): string {
  if (Array.isArray(value))
    return value.join(', ')
  if (value == null)
    return ''
  return String(value)
}

function sameValue(a: unknown, b: unknown): boolean {
  return (
    displayValue(a).trim().toLocaleLowerCase()
    === displayValue(b).trim().toLocaleLowerCase()
  )
}

function isEmptyValue(value: unknown): boolean {
  return displayValue(value).trim() === ''
}

export default function ZoteroMigrate() {
  const [directory, setDirectory] = useState('')
  const [firstRow, setFirstRow] = useState(0)
  const [scan, setScan] = useState<ZoteroScan | null>(null)
  const [selectedPapers, setSelectedPapers] = useState<Set<string>>(() => new Set())
  const [selectedFiles, setSelectedFiles] = useState<
    Record<string, Set<string>>
  >({})
  const [fieldChoices, setFieldChoices] = useState<
    Record<string, Record<string, 'library' | 'zotero'>>
  >({})
  const [choiceOverrides, setChoiceOverrides] = useState<Record<string, boolean>>(
    {},
  )
  const [defaultAsNew, setDefaultAsNew] = useState(false)
  const [focusedId, setFocusedId] = useState<string | null>(null)
  const [expandedFolders, setExpandedFolders] = useState<Set<string>>(
    () => new Set(),
  )
  const [expandedDuplicates, setExpandedDuplicates] = useState<Set<string>>(
    () => new Set(),
  )
  const [busy, setBusy] = useState(false)
  const [progress, setProgress] = useState({
    completed: 0,
    total: 0,
    title: '',
  })
  const [summary, setSummary] = useState<{
    imported: number
    merged: number
    failed: number
    files: number
    errors: string[]
  } | null>(null)
  const directoryManuallySelectedRef = useRef(false)
  /** 导入进行中的进度订阅退订句柄：组件卸载时兜底退订 */
  const offProgressRef = useRef<(() => void) | null>(null)
  useEffect(() => () => offProgressRef.current?.(), [])

  useEffect(() => {
    let active = true
    void window.api
      .zoteroDefaultDirectory()
      .then(({ path }) => {
        if (active && path && !directoryManuallySelectedRef.current)
          setDirectory(path)
      })
      .catch((error) => {
        if (active) {
          toast.error(
            `读取 Zotero 默认目录失败：${String((error as Error)?.message ?? error)}`,
          )
        }
      })
    return () => {
      active = false
    }
  }, [])

  const selectedFileCount = useMemo(
    () =>
      Object.values(selectedFiles).reduce((sum, files) => sum + files.size, 0),
    [selectedFiles],
  )
  const buildTree = (paper: ZoteroPaper) => toTree(paper.attachments)
  const focused = useMemo(() => scan?.papers.find(paper => paper.id === focusedId) ?? scan?.papers[0] ?? null, [scan, focusedId])
  const focusedDuplicate = focused?.duplicate ?? null
  const mergeDiffFields
    = focused && focusedDuplicate
      ? ZOTERO_MERGE_FIELDS.filter(
          field =>
            !sameValue(focused.metadata[field], focusedDuplicate.fields[field]),
        )
      : []
  const duplicateCount = useMemo(() => scan
    ? scan.papers.filter(paper => paper.duplicate).length
    : 0, [scan])
  const choiceOf = useCallback((paper: ZoteroPaper): boolean =>
    choiceOverrides[paper.id]
    ?? (paper.duplicate?.match === 'doi'
      ? false
      : defaultAsNew), [choiceOverrides, defaultAsNew])
  const choiceIsOverridden = (paper: ZoteroPaper): boolean =>
    choiceOverrides[paper.id] !== undefined
    && choiceOverrides[paper.id]
    !== (paper.duplicate?.match === 'doi'
      ? false
      : defaultAsNew)
  const fieldChoiceOf = (
    paper: ZoteroPaper,
    field: (typeof ZOTERO_MERGE_FIELDS)[number],
  ): 'library' | 'zotero' => {
    const chosen = fieldChoices[paper.id]?.[field]
    if (chosen)
      return chosen
    return isEmptyValue(paper.duplicate?.fields[field])
      && !isEmptyValue(paper.metadata[field])
      ? 'zotero'
      : 'library'
  }
  const plannedNew = useMemo(() => scan
    ? scan.papers.filter(
      paper =>
        selectedPapers.has(paper.id)
        && (!paper.duplicate || choiceOf(paper)),
    ).length
    : 0, [scan, selectedPapers, choiceOf])
  const plannedMerged = selectedPapers.size - plannedNew

  const pickDirectory = async (): Promise<void> => {
    try {
      const result = await window.api.zoteroPickDirectory()
      if (!result.canceled && result.path) {
        directoryManuallySelectedRef.current = true
        setDirectory(result.path)
        setScan(null)
        setSummary(null)
      }
    }
    catch (error) {
      toast.error(
        `选择目录失败：${String((error as Error)?.message ?? error)}`,
      )
    }
  }

  const runScan = async (): Promise<void> => {
    if (!directory || busy)
      return
    setBusy(true)
    setSummary(null)
    try {
      const result = await window.api.zoteroScan(directory)
      for (let page = 1; page < result.batchCount; page++)
        result.papers.push(...await window.api.zoteroScanPage(result.scanId, page))
      setFirstRow(0)
      setScan(result)
      const preselected = result.papers.filter(paper => !paper.duplicate)
      setSelectedPapers(new Set(preselected.map(paper => paper.id)))
      setSelectedFiles(
        Object.fromEntries(
          result.papers.map(paper => [
            paper.id,
            new Set(paper.duplicate
              ? []
              : paper.attachments.map(file => file.path)),
          ]),
        ),
      )
      setFieldChoices({})
      setChoiceOverrides({})
      setExpandedFolders(new Set())
      setFocusedId(result.papers[0]?.id ?? null)
    }
    catch (error) {
      toast.error(
        `扫描 Zotero 失败：${String((error as Error)?.message ?? error)}`,
      )
    }
    finally {
      setBusy(false)
    }
  }

  const togglePaper = (paper: ZoteroPaper, checked: boolean): void => {
    setSelectedPapers((current) => {
      const next = new Set(current)
      if (checked)
        next.add(paper.id)
      else next.delete(paper.id)
      return next
    })
    setSelectedFiles(current => ({
      ...current,
      [paper.id]: checked
        ? new Set(paper.attachments.map(file => file.path))
        : new Set(),
    }))
  }

  const toggleFile = (
    paperId: string,
    path: string,
    checked: boolean,
  ): void => {
    setSelectedFiles((current) => {
      const next = new Set(current[paperId] ?? [])
      if (checked)
        next.add(path)
      else next.delete(path)
      return { ...current, [paperId]: next }
    })
  }

  const toggleFolder = (
    paper: ZoteroPaper,
    node: TreeNode,
    checked: boolean,
  ): void => {
    for (const file of paper.attachments) {
      if (file.path.startsWith(`${node.path}/`))
        toggleFile(paper.id, file.path, checked)
    }
  }

  const chooseDuplicate = (paper: ZoteroPaper, asNew: boolean): void => {
    setChoiceOverrides((current) => {
      const next = { ...current }
      const fallback = paper.duplicate?.match === 'doi'
        ? false
        : defaultAsNew
      if (asNew === fallback)
        delete next[paper.id]
      else next[paper.id] = asNew
      return next
    })
  }

  const followDuplicateDefault = (paperId: string): void => {
    setChoiceOverrides((current) => {
      const next = { ...current }
      delete next[paperId]
      return next
    })
  }

  const toggleFieldPanel = (paperId: string): void => {
    setExpandedDuplicates((current) => {
      const next = new Set(current)
      if (next.has(paperId))
        next.delete(paperId)
      else next.add(paperId)
      return next
    })
  }

  const importSelected = async (): Promise<void> => {
    if (!scan || busy || !selectedPapers.size)
      return
    const selections = scan.papers
      .filter(paper => selectedPapers.has(paper.id))
      .map(paper => ({
        id: paper.id,
        files: [
          ...(selectedFiles[paper.id] ?? []),
        ],
        fields: paper.duplicate
          ? Object.fromEntries(
              ZOTERO_MERGE_FIELDS.filter(
                field => fieldChoiceOf(paper, field) === 'zotero',
              ).map(field => [field, 'zotero' as const]),
            )
          : undefined,
        asNew: Boolean(paper.duplicate) && choiceOf(paper),
      }))
    setBusy(true)
    setProgress({ completed: 0, total: selections.length, title: '' })
    useProjectProgress.getState().startZoteroImport(selections.length)
    const off = window.api.on('zotero-import-progress', (event) => {
      const payload = event.payload
      const nextProgress = {
        completed: Number(payload.completed ?? 0),
        total: Number(payload.total ?? 0),
        title: String(payload.title ?? ''),
      }
      setProgress(nextProgress)
      useProjectProgress.getState().setZoteroImportProgress(nextProgress)
    })
    // 导入进行中组件卸载(切走 Add 页)时由卸载清理兜底退订,不留越期监听
    offProgressRef.current = off
    try {
      const result = await window.api.zoteroImport(scan.scanId, selections)
      setSummary(result)
      if (result.errors.length)
        toast.error(`导入完成，${result.failed} 项失败`)
      else toast.success(`已导入 ${result.imported + result.merged} 篇文献`)
    }
    catch (error) {
      toast.error(`导入失败：${String((error as Error)?.message ?? error)}`)
    }
    finally {
      off()
      offProgressRef.current = null
      useProjectProgress.getState().clearZoteroImport()
      setBusy(false)
    }
  }

  const renderTree = (
    paper: ZoteroPaper,
    nodes: TreeNode[],
    depth = 0,
  ): ReactNode =>
    nodes.map((node) => {
      if (node.file) {
        const checked = selectedFiles[paper.id]?.has(node.path) ?? false
        return (
          <div
            key={node.path}
            className="flex h-9 items-center gap-2 border-t border-hairline px-3 first:border-t-0"
            style={{ paddingLeft: `${12 + depth * 16}px` }}
          >
            <Checkbox
              checked={checked}
              onChange={value => toggleFile(paper.id, node.path, value)}
              aria-label={`选择附件 ${node.path}`}
            />
            <FileIcon fileName={node.file.path} className="size-4 flex-none" />
            <span
              className="min-w-0 flex-1 truncate text-sm text-text"
              title={node.path}
            >
              {node.name}
            </span>
            <span className="flex-none text-xs text-faint tabular-nums">
              {fmtBytes(node.file.size)}
            </span>
          </div>
        )
      }
      const descendants = paper.attachments.filter(file =>
        file.path.startsWith(`${node.path}/`),
      )
      const checkedCount = descendants.filter(file =>
        selectedFiles[paper.id]?.has(file.path),
      ).length
      const expanded = expandedFolders.has(`${paper.id}:${node.path}`)
      return (
        <div key={node.path}>
          <div
            className="flex h-9 items-center gap-2 border-t border-hairline px-3 first:border-t-0"
            style={{ paddingLeft: `${12 + depth * 16}px` }}
          >
            <Button
              type="button"
              variant="ghost"
              size="icon-2xs"
              aria-label={`${expanded ? '收起' : '展开'}文件夹 ${node.name}`}
              onClick={() =>
                setExpandedFolders((current) => {
                  const next = new Set(current)
                  const key = `${paper.id}:${node.path}`
                  if (next.has(key))
                    next.delete(key)
                  else next.add(key)
                  return next
                })}
            >
              {expanded
                ? (
                    <ChevronDown />
                  )
                : (
                    <ChevronRight />
                  )}
            </Button>
            <Checkbox
              checked={
                descendants.length > 0 && checkedCount === descendants.length
              }
              onChange={value => toggleFolder(paper, node, value)}
              aria-label={`选择文件夹 ${node.name}`}
            />
            {expanded
              ? (
                  <FolderOpen size={15} className="flex-none text-muted" />
                )
              : (
                  <Folder size={15} className="flex-none text-muted" />
                )}
            <span className="min-w-0 flex-1 truncate text-sm text-text">
              {node.name}
            </span>
            <span className="flex-none text-xs text-faint">
              {checkedCount}
              /
              {descendants.length}
              {' '}
              个文件
            </span>
          </div>
          {expanded
            ? renderTree(paper, node.children, depth + 1)
            : null}
        </div>
      )
    })

  return (
    <div className="flex items-start gap-6 @max-[45rem]:flex-col @max-[45rem]:items-stretch">
      <section className="flex min-h-128 min-w-0 flex-1 flex-col overflow-hidden rounded-lg border border-panel-border bg-panel">
        <div className="flex items-center gap-3 border-b border-hairline px-3.5 py-2.5">
          <div
            className="min-w-0 flex-1 truncate text-sm text-text"
            title={directory || '选择 Zotero 数据目录'}
          >
            {directory || '选择 Zotero 数据目录'}
          </div>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => void pickDirectory()}
          >
            <FolderOpen />
            选择目录
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={!directory || busy}
            onClick={() => void runScan()}
          >
            <RefreshCw className={cn(busy && 'animate-spin')} />
            {busy && !scan
              ? '扫描中'
              : '扫描'}
          </Button>
        </div>

        {scan
          ? (
              <>
                <div className="flex items-center gap-3 border-b border-hairline px-3.5 py-2 text-sm text-muted">
                  <span>
                    扫描到
                    {' '}
                    {scan.papers.length}
                    {' '}
                    篇文献 ·
                    {' '}
                    {scan.attachmentCount}
                    {' '}
                    个附件
                  </span>
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    className="ml-auto"
                    onClick={() => {
                      const clear = selectedPapers.size === scan.papers.length
                      setSelectedPapers(
                        clear
                          ? new Set()
                          : new Set(scan.papers.map(paper => paper.id)),
                      )
                      setSelectedFiles(
                        Object.fromEntries(
                          scan.papers.map(paper => [
                            paper.id,
                            clear
                              ? new Set<string>()
                              : new Set(paper.attachments.map(file => file.path)),
                          ]),
                        ),
                      )
                    }}
                  >
                    <CheckSquare />
                    {selectedPapers.size === scan.papers.length
                      ? '取消全选'
                      : '全选文献'}
                  </Button>
                </div>
                <div
                  key={scan.scanId}
                  className="min-h-0 flex-1 overflow-y-auto"
                  onScroll={event => setFirstRow(Math.max(0, Math.floor(event.currentTarget.scrollTop / 64) - 6))}
                >
                  <div style={{ paddingTop: firstRow * 64, paddingBottom: Math.max(0, scan.papers.length - firstRow - 96) * 64 }}>
                    {scan.papers.slice(firstRow, firstRow + 96).map((paper) => {
                      const fileCount = selectedFiles[paper.id]?.size ?? 0
                      const isFocused = focused?.id === paper.id
                      return (
                        <div
                          key={paper.id}
                          style={{ height: 64 }}
                          className={cn(
                            'flex cursor-pointer items-center gap-2.5 border-b border-hairline px-3.5 py-2 transition-colors last:border-b-0',
                            isFocused ? 'bg-blue-soft' : 'hover:bg-hover',
                          )}
                          onClick={() => setFocusedId(paper.id)}
                        >
                          <Checkbox
                            checked={selectedPapers.has(paper.id)}
                            onChange={checked => togglePaper(paper, checked)}
                            aria-label={`选择文献 ${paper.metadata.title}`}
                          />
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            className="h-auto min-w-0 flex-1 flex-col items-stretch justify-start gap-0 rounded-none px-0 text-left hover:bg-transparent"
                            onClick={() => setFocusedId(paper.id)}
                          >
                            <span
                              className="block truncate text-sm font-medium text-text"
                              title={paper.metadata.title}
                            >
                              {paper.metadata.title}
                            </span>
                            <span className="mt-0.5 block truncate text-xs text-faint">
                              {[
                                authorsSummary(paper.metadata.authors),
                                paper.metadata.year,
                                paper.metadata.venue,
                              ]
                                .filter(Boolean)
                                .join(' · ')}
                            </span>
                          </Button>
                          {paper.duplicate
                            ? (
                                <span className="flex-none rounded-full border border-want/30 px-2 py-0.5 text-xs text-want-text">
                                  已在库
                                </span>
                              )
                            : null}
                          <span className="flex-none text-xs text-muted">
                            {fileCount}
                            /
                            {paper.attachments.length}
                            {' '}
                            个附件
                          </span>
                        </div>
                      )
                    })}
                  </div>
                </div>
              </>
            )
          : (
              <div className="flex flex-1 items-center justify-center px-6 py-12 text-sm text-muted">
                选择 Zotero 数据目录后扫描文献与附件。
              </div>
            )}
      </section>

      <aside className="sticky top-12 flex w-78 flex-none flex-col gap-3 rounded-lg border border-panel-border bg-panel-soft p-3.5 @max-[45rem]:static @max-[45rem]:w-full">
        <span className="text-sm font-semibold text-muted">选中文献</span>
        {focused
          ? (
              <>
                <div className="flex flex-col gap-1">
                  <div className="text-base leading-snug font-semibold text-text">
                    {focused.metadata.title}
                  </div>
                  <div className="flex flex-col gap-0.5 text-sm leading-6 text-muted">
                    <span className="truncate">
                      {authorsSummary(focused.metadata.authors) || '作者未提供'}
                    </span>
                    <span className="truncate">
                      {[focused.metadata.year, focused.metadata.venue].filter(Boolean).join(' · ')
                        || '出处未提供'}
                    </span>
                  </div>
                </div>
                {focusedDuplicate
                  ? (
                      <div className="flex items-center gap-1.5">
                        <span
                          className="min-w-0 flex-1 truncate text-xs text-muted"
                          title={focusedDuplicate.title ?? ''}
                        >
                          {focusedDuplicate.title
                            ? `已在库中：《${focusedDuplicate.title}》`
                            : '已在库中：条目无标题'}
                        </span>
                        <span className="flex-none rounded-full border border-want/30 px-2 py-0.5 text-xs text-want-text">
                          {focusedDuplicate.match === 'title'
                            ? '标题相同'
                            : 'DOI 相同'}
                        </span>
                      </div>
                    )
                  : null}
                {focusedDuplicate
                  ? (
                      <div className="flex flex-col gap-1.5">
                        <span className="text-xs text-muted">重复处理</span>
                        {focusedDuplicate.match === 'doi'
                          ? (
                              <div className="flex flex-col gap-0.5">
                                <span className="text-sm text-text">合并到库内这篇</span>
                                <span className="text-xs text-muted">
                                  DOI 相同，只能合并到已有条目
                                </span>
                              </div>
                            )
                          : (
                              <div
                                role="radiogroup"
                                aria-label="重复项处理方式"
                                className="flex flex-col gap-2"
                              >
                                <label className="flex cursor-pointer items-start gap-2">
                                  <Radio
                                    className="mt-0.5"
                                    name={`duplicate-choice-${focused.id}`}
                                    checked={!choiceOf(focused)}
                                    onChange={() => chooseDuplicate(focused, false)}
                                  />
                                  <span className="min-w-0">
                                    <span className="block text-sm text-text">
                                      合并到库内这篇
                                    </span>
                                    <span className="block text-xs text-muted">
                                      附件与标签并入已有论文
                                    </span>
                                  </span>
                                </label>
                                <label className="flex cursor-pointer items-start gap-2">
                                  <Radio
                                    className="mt-0.5"
                                    name={`duplicate-choice-${focused.id}`}
                                    checked={choiceOf(focused)}
                                    onChange={() => chooseDuplicate(focused, true)}
                                  />
                                  <span className="min-w-0">
                                    <span className="block text-sm text-text">
                                      新建一条独立记录
                                    </span>
                                    <span className="block text-xs text-muted">
                                      库里会多出一篇同标题论文
                                    </span>
                                  </span>
                                </label>
                              </div>
                            )}
                        {!choiceOf(focused) && mergeDiffFields.length
                          ? (
                              <Button
                                variant="ghost"
                                size="xs"
                                type="button"
                                className="h-auto w-fit justify-start p-0"
                                aria-expanded={expandedDuplicates.has(focused.id)}
                                onClick={() => toggleFieldPanel(focused.id)}
                              >
                                字段取舍 ·
                                {' '}
                                {mergeDiffFields.length}
                                {' '}
                                项不同
                                {expandedDuplicates.has(focused.id)
                                  ? (
                                      <ChevronDown />
                                    )
                                  : (
                                      <ChevronRight />
                                    )}
                              </Button>
                            )
                          : null}
                        {choiceIsOverridden(focused)
                          ? (
                              <Button
                                variant="ghost"
                                size="xs"
                                type="button"
                                className="h-auto w-fit justify-start p-0"
                                onClick={() => followDuplicateDefault(focused.id)}
                              >
                                <RotateCcw />
                                已单独设置 · 恢复跟随默认
                              </Button>
                            )
                          : null}
                        {!choiceOf(focused)
                          && expandedDuplicates.has(focused.id)
                          && mergeDiffFields.length
                          ? (
                              <div className="rounded-md border border-panel-border bg-panel px-2.5">
                                {mergeDiffFields.map((field) => {
                                  // Zotero 侧为空的字段不提供「采用」项：空值方向会被导入端忽略，列为可选会误导
                                  const canTakeZotero = !isEmptyValue(focused.metadata[field])
                                  return (
                                    <div
                                      key={field}
                                      className="border-b border-hairline py-2 last:border-b-0"
                                    >
                                      <div className="flex items-center justify-between gap-2">
                                        <span className="text-xs text-muted">
                                          {FIELD_LABELS[field]}
                                        </span>
                                        <Select
                                          ariaLabel={`${FIELD_LABELS[field]}合并来源`}
                                          triggerClassName="h-6 w-auto px-1.5 py-0 text-xs"
                                          contentClassName="w-auto"
                                          value={fieldChoiceOf(focused, field)}
                                          options={[
                                            { value: 'library', label: '保留库内' },
                                            ...(canTakeZotero
                                              ? [
                                                  { value: 'zotero', label: '采用 Zotero' },
                                                ]
                                              : []),
                                          ]}
                                          onChange={value =>
                                            setFieldChoices(current => ({
                                              ...current,
                                              [focused.id]: {
                                                ...current[focused.id],
                                                [field]: value as
                                                | 'library'
                                                | 'zotero',
                                              },
                                            }))}
                                        />
                                      </div>
                                      <div className="mt-1 flex flex-col gap-0.5 text-xs">
                                        <span
                                          className="truncate text-faint"
                                          title={displayValue(
                                            focusedDuplicate.fields[field],
                                          )}
                                        >
                                          库内：
                                          {displayValue(focusedDuplicate.fields[field])
                                            || '（空）'}
                                        </span>
                                        <span
                                          className="truncate text-text"
                                          title={displayValue(focused.metadata[field])}
                                        >
                                          Zotero：
                                          {displayValue(focused.metadata[field]) || '（空）'}
                                        </span>
                                      </div>
                                    </div>
                                  )
                                })}
                              </div>
                            )
                          : null}
                      </div>
                    )
                  : null}
                <div className="h-px bg-hairline" />
                {focused.attachments.length
                  ? (
                      <div className="overflow-hidden rounded-md border border-panel-border bg-panel">
                        {renderTree(focused, buildTree(focused))}
                      </div>
                    )
                  : (
                      <p className="m-0 text-sm text-faint">没有可读取的附件</p>
                    )}
              </>
            )
          : (
              <p className="m-0 text-sm leading-6 text-faint">
                {scan
                  ? '选择左侧文献后，可在这里处理重复记录、选择字段和附件。'
                  : '扫描完成后，可在这里处理重复记录、选择字段和附件，再执行导入。'}
              </p>
            )}
        <div className="h-px bg-hairline" />
        <div className="text-sm leading-6 text-muted">
          已选
          {' '}
          {selectedPapers.size}
          {' '}
          篇 ·
          {' '}
          {selectedFileCount}
          {' '}
          个附件
        </div>
        {duplicateCount
          ? (
              <div className="flex flex-col gap-1.5">
                <span className="text-sm leading-6 text-muted">
                  重复项（
                  {duplicateCount}
                  {' '}
                  篇）默认
                </span>
                <Segmented<'merge' | 'new'>
                  value={defaultAsNew ? 'new' : 'merge'}
                  options={[
                    { label: '合并到库内', value: 'merge' },
                    { label: '新建独立记录', value: 'new' },
                  ]}
                  onChange={value => setDefaultAsNew(value === 'new')}
                  label="重复项默认处理方式"
                />
              </div>
            )
          : null}
        <div className="text-sm leading-6 text-muted">
          预计新建
          {' '}
          {plannedNew}
          {' '}
          篇 · 合并
          {' '}
          {plannedMerged}
          {' '}
          篇
        </div>
        {summary
          ? (
              <div className="text-sm leading-6 text-muted">
                完成：新建
                {' '}
                {summary.imported}
                {' '}
                篇 · 合并
                {' '}
                {summary.merged}
                {' '}
                篇 · 导入
                {' '}
                {summary.files}
                {' '}
                个文件 · 失败
                {summary.failed}
                {' '}
                项
                {summary.errors.length
                  ? (
                      <div className="mt-1 max-h-16 overflow-auto text-xs text-danger-text">
                        {summary.errors.slice(0, 3).join('；')}
                      </div>
                    )
                  : null}
              </div>
            )
          : null}
        {busy && scan
          ? (
              <div className="text-xs text-muted">
                导入中
                {' '}
                {progress.completed}
                /
                {progress.total}
                {progress.title
                  ? ` · ${progress.title}`
                  : ''}
              </div>
            )
          : null}
        <Button
          type="button"
          size="lg"
          className="w-full"
          disabled={!scan || !selectedPapers.size || busy || Boolean(summary)}
          onClick={() => void importSelected()}
        >
          <Download />
          {busy
            ? '正在处理…'
            : `导入选中文献（${selectedPapers.size}）`}
        </Button>
      </aside>
    </div>
  )
}
