import { DiffEditor } from '@monaco-editor/react'
import { Button } from '@renderer/components/ui/Button'
import Checkbox from '@renderer/components/ui/Checkbox'
import FileIcon from '@renderer/components/ui/FileIcon'
import Radio from '@renderer/components/ui/Radio'
import FileTree from '@renderer/components/widget/file-tree/FileTree'
import { type FileTreeDirectoryNode, type FileTreeNode } from '@renderer/components/widget/file-tree/types'
import { OVERLEAF_ACTION_LABELS } from '@renderer/features/latex/lib/overleafLabels'
import { cn } from '@renderer/lib/cn'
import { ensureMonacoConfigured, suppressMonacoFindCloseHover } from '@renderer/lib/monaco'
import { useResolvedTheme } from '@renderer/lib/theme'
import { fmtBytes } from '@shared/lib/fmtBytes'
import { canBatchResolveOverleaf, OVERLEAF_CONFLICT_PREVIEW_MAX_BYTES, type OverleafConflictVersion, type OverleafPlanFilePreview, type OverleafSyncConflict, type OverleafSyncPlan } from '@shared/overleaf'
import { Check, ChevronDown, ChevronRight, Folder, FolderOpen, RefreshCw } from 'lucide-react'
import { useEffect, useId, useMemo, useState } from 'react'
import '@renderer/features/latex/components/overleafConflictComparison.css'

ensureMonacoConfigured()

const CONFLICT_LABELS = {
  modified_both: '本地与远端都已修改',
  remote_deleted_local_modified: '本地已修改，远端已删除',
  local_deleted_remote_modified: '本地已删除，远端已修改',
} satisfies Record<OverleafSyncConflict['kind'], string>

const CHOICES = {
  modified_both: ['保留本地', '保留远端'],
  remote_deleted_local_modified: ['恢复远端文件', '保留删除（删除本地文件）'],
  local_deleted_remote_modified: ['保留删除（删除远端文件）', '恢复本地文件'],
} satisfies Record<OverleafSyncConflict['kind'], [string, string]>

/**
 * @description 同步计划文件树中的可执行项目。
 */
type PlanReviewFile
  = { path: string, action: 'conflict', kind: OverleafSyncConflict['kind'] }
    | { path: string, action: 'upload' | 'download' | 'merge' | 'delete_remote' | 'delete_local' }

const TREE_ICON_CLASS = 'size-3.5 flex-none'
const TREE_ROW_CLASS = 'w-full justify-start gap-1.5 text-left'
const NAME_ORDER = new Intl.Collator(undefined, { numeric: true })

function buildPlanTree(files: PlanReviewFile[]) {
  const root: FileTreeDirectoryNode<PlanReviewFile> = {
    kind: 'directory',
    name: '',
    path: '',
    children: [],
  }
  const directories = new Map<string, FileTreeDirectoryNode<PlanReviewFile>>()

  for (const file of files) {
    const segments = file.path.split('/')
    const name = segments.pop() ?? file.path
    let parent = root
    for (const folderName of segments) {
      const path = parent.path
        ? `${parent.path}/${folderName}`
        : folderName
      let folder = directories.get(path)
      if (!folder) {
        folder = {
          kind: 'directory',
          name: folderName,
          path,
          children: [],
        }
        directories.set(path, folder)
        parent.children.push(folder)
      }
      parent = folder
    }
    parent.children.push({
      kind: 'file',
      name,
      path: file.path,
      data: file,
    })
  }

  for (const directory of [
    root,
    ...directories.values(),
  ]) {
    directory.children.sort((a, b) => Number(a.kind === 'file') - Number(b.kind === 'file') || NAME_ORDER.compare(a.name, b.name))
  }

  let first: FileTreeNode<PlanReviewFile> | undefined = root.children[0]
  while (first?.kind === 'directory')
    first = first.children[0]
  return { nodes: root.children, first: first?.data }
}

/**
 * @description 当前计划内文件的读取结果。
 */
type PreviewState = { data: OverleafPlanFilePreview } | { error: string } | null

function VersionFallback({ version }: { version: OverleafConflictVersion }) {
  if (version.kind === 'text')
    return <pre className="h-full overflow-auto p-3 font-mono text-xs wrap-anywhere whitespace-pre-wrap">{version.text}</pre>
  return (
    <p className="p-3 text-sm text-muted">
      {version.kind === 'deleted'
        ? '文件已删除'
        : version.kind === 'too_large'
          ? `文件超过 ${fmtBytes(OVERLEAF_CONFLICT_PREVIEW_MAX_BYTES)}，无法预览`
          : '二进制或非 UTF-8 文件，无法预览'}
    </p>
  )
}

function PlanFilePreview({ paperId, workspaceRoot, planId, path, item, selected, onMerge }: {
  selected: boolean
  onMerge: () => void
  paperId: string
  workspaceRoot: string
  planId: string
  path: string
  item: PlanReviewFile
}) {
  const [state, setState] = useState<PreviewState>(null)
  const [attempt, setAttempt] = useState(0)
  const [showProposal, setShowProposal] = useState(selected)
  const theme = useResolvedTheme()
  useEffect(() => {
    let active = true
    void window.api.latexOverleafPlanFileRead(paperId, workspaceRoot, planId, path)
      .then((data) => {
        if (active)
          setState({ data })
      })
      .catch((error: unknown) => {
        if (active) {
          setState({
            error: error instanceof Error
              ? error.message
              : String(error),
          })
        }
      })
    return () => {
      active = false
    }
  }, [
    paperId,
    workspaceRoot,
    planId,
    path,
    attempt,
  ])

  const preview = state && 'data' in state
    ? state.data
    : undefined
  const isTextOrDeleted = (version: OverleafConflictVersion) => version.kind === 'text' || version.kind === 'deleted'
  const left = preview?.local.kind === 'text'
    ? preview.local.text
    : ''
  const right = showProposal && preview?.proposal
    ? preview.proposal
    : preview?.remote.kind === 'text'
      ? preview.remote.text
      : ''
  const sideLabel = (side: 'local' | 'remote', version: OverleafConflictVersion | undefined) => {
    if (version?.kind !== 'deleted') {
      return side === 'local'
        ? '本地'
        : '远端'
    }
    if ((item.action === 'upload' && side === 'remote') || (item.action === 'download' && side === 'local')) {
      return `${side === 'local'
        ? '本地'
        : '远端'}（尚不存在）`
    }
    return `${side === 'local'
      ? '本地'
      : '远端'}（已删除）`
  }
  return (
    <div className="overleaf-conflict-preview flex min-h-0 flex-1 flex-col overflow-hidden rounded-md border border-hairline">
      {preview?.proposal && (
        <div className="flex flex-wrap items-center gap-2 border-b border-hairline p-2">
          <Button type="button" size="sm" variant="ghost" onClick={() => setShowProposal(!showProposal)}>
            {showProposal ? '查看远端原文' : '预览合并结果'}
          </Button>
          {showProposal && (
            <Button type="button" size="sm" disabled={selected} onClick={onMerge}>
              {selected ? '已选择合并结果' : '使用合并结果同步两侧'}
            </Button>
          )}
        </div>
      )}
      <div className="grid grid-cols-2 divide-x divide-hairline border-b border-hairline bg-panel-soft text-sm text-text">
        <div className="min-w-0 truncate px-3 py-1.5">{sideLabel('local', preview?.local)}</div>
        <div className="min-w-0 truncate px-3 py-1.5">
          {showProposal && preview?.proposal
            ? '合并结果'
            : sideLabel('remote', preview?.remote)}
        </div>
      </div>
      <div className="overleaf-conflict-diff min-h-0 flex-1">
        {!state
          ? <p className="p-3 text-sm text-muted" role="status">正在读取双方版本…</p>
          : 'error' in state
            ? (
                <div className="flex items-start justify-between gap-2 p-3 text-sm">
                  <p className="text-danger-text" role="alert">{state.error}</p>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => {
                      setState(null)
                      setAttempt(value => value + 1)
                    }}
                  >
                    <RefreshCw aria-hidden />
                    重试
                  </Button>
                </div>
              )
            : isTextOrDeleted(state.data.local) && isTextOrDeleted(state.data.remote)
              ? (
                  <DiffEditor
                    onMount={suppressMonacoFindCloseHover}
                    original={left}
                    modified={right}
                    language="plaintext"
                    theme={theme === 'dark'
                      ? 'vs-dark'
                      : 'vs'}
                    height="100%"
                    options={{
                      automaticLayout: true,
                      readOnly: true,
                      originalEditable: false,
                      renderSideBySide: true,
                      useInlineViewWhenSpaceIsLimited: false,
                      splitViewDefaultRatio: 0.5,
                      enableSplitViewResizing: false,
                      diffWordWrap: 'on',
                      renderOverviewRuler: false,
                      renderIndicators: true,
                      ignoreTrimWhitespace: false,
                      minimap: { enabled: false },
                      scrollBeyondLastLine: false,
                      originalAriaLabel: '本地文件内容',
                      modifiedAriaLabel: '远端文件内容',
                    }}
                  />
                )
              : (
                  <div className="grid h-full grid-cols-2 divide-x divide-hairline">
                    <div className="min-w-0 overflow-hidden"><VersionFallback version={state.data.local} /></div>
                    <div className="min-w-0 overflow-hidden"><VersionFallback version={state.data.remote} /></div>
                  </div>
                )}
      </div>
      {preview?.local.kind === 'text' && preview.remote.kind === 'text'
        && left.replace(/\r\n?/g, '\n') === right.replace(/\r\n?/g, '\n')
        && <p className="border-t border-hairline px-3 py-1 text-xs text-muted">可见内容相同，文件的换行格式或编码标记不同。</p>}
    </div>
  )
}

export default function OverleafConflictComparison({ paperId, workspaceRoot, plan, resolutions, approvedDeletes, onResolve, onResolveAll, onApproveDelete }: {
  paperId: string
  workspaceRoot: string
  plan: OverleafSyncPlan
  resolutions: Readonly<Record<string, 'local' | 'remote' | 'skip' | 'merge'>>
  approvedDeletes: ReadonlySet<string>
  onResolve: (path: string, side: 'local' | 'remote' | 'skip' | 'merge') => void
  onResolveAll: (side: 'local' | 'remote' | 'skip') => void
  onApproveDelete: (path: string, approved: boolean) => void
}) {
  const treeFiles = useMemo<PlanReviewFile[]>(() => [
    ...plan.uploads.map(path => ({ path, action: 'upload' as const })),
    ...plan.downloads.map(path => ({ path, action: 'download' as const })),
    ...plan.merges.map(path => ({ path, action: 'merge' as const })),
    ...plan.deleteRemote.map(path => ({ path, action: 'delete_remote' as const })),
    ...plan.deleteLocal.map(path => ({ path, action: 'delete_local' as const })),
    ...plan.conflicts.map(conflict => ({ path: conflict.path, action: 'conflict' as const, kind: conflict.kind })),
  ], [plan])
  const [onlyPending, setOnlyPending] = useState(false)
  const unresolved = treeFiles.filter(file => file.action === 'conflict' && !Object.hasOwn(resolutions, file.path))
  const filtered = onlyPending && unresolved.length > 0
  const visible = filtered
    ? unresolved
    : treeFiles
  const tree = buildPlanTree(visible)
  const [activePath, setActivePath] = useState<string>()
  const active = visible.find(file => file.path === activePath) ?? tree.first
  const radioId = useId()
  if (!active)
    return null

  const conflict = active.action === 'conflict'
    ? plan.conflicts.find(item => item.path === active.path)
    : undefined
  const current = conflict
    ? resolutions[active.path]
    : undefined
  const choices = conflict
    ? [
        { side: 'local' as const, label: CHOICES[conflict.kind][0] },
        { side: 'remote' as const, label: CHOICES[conflict.kind][1] },
        { side: 'skip' as const, label: '跳过' },
      ]
    : []
  const deleteAction = active.action === 'delete_remote' || active.action === 'delete_local'
  const contextLabel = conflict?.interrupted
    ? '上次写入未确认，请核对两个版本并单独选择'
    : conflict?.emptied
      ? '一侧内容已清空，请确认要保留的版本'
      : active.action === 'conflict'
        ? CONFLICT_LABELS[active.kind]
        : null

  return (
    <div className="overleaf-sync-review min-h-0 min-w-0">
      <nav aria-label="同步文件" className="overleaf-sync-review-tree min-h-0 min-w-0 overflow-hidden rounded-md border border-hairline bg-panel-soft">
        <div className="flex flex-none items-center justify-between gap-2 border-b border-hairline px-2 py-1.5 text-xs">
          <strong className="font-medium text-text">文件</strong>
          <span className="text-muted">{visible.length}</span>
        </div>
        {plan.conflicts.length > 1 && (
          <div className="flex flex-wrap gap-1 border-b border-hairline p-2 text-xs">
            <Button type="button" size="sm" variant="ghost" disabled={!unresolved.length} onClick={() => setOnlyPending(!filtered)}>
              {filtered
                ? '显示全部'
                : `仅未处理（${unresolved.length}）`}
            </Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => onResolveAll('skip')}>全部跳过冲突</Button>
            {plan.conflicts.some(canBatchResolveOverleaf) && (
              <>
                <span className="w-full text-muted">仅处理普通修改冲突</span>
                <Button type="button" size="sm" variant="ghost" onClick={() => onResolveAll('local')}>全部保留本地</Button>
                <Button type="button" size="sm" variant="ghost" onClick={() => onResolveAll('remote')}>全部保留远端</Button>
              </>
            )}
          </div>
        )}
        <div className="min-h-0 flex-1 overflow-y-auto p-1">
          <FileTree
            nodes={tree.nodes}
            renderDirectory={({ node, depth, collapsed, toggle, children }) => {
              const Arrow = collapsed ? ChevronRight : ChevronDown
              const FolderIcon = collapsed ? Folder : FolderOpen
              return (
                <div>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className={TREE_ROW_CLASS}
                    style={{ paddingInlineStart: `${0.5 + depth * 0.875}rem` }}
                    aria-expanded={!collapsed}
                    title={node.path}
                    onClick={toggle}
                  >
                    <Arrow className={TREE_ICON_CLASS} aria-hidden />
                    <FolderIcon className={TREE_ICON_CLASS} aria-hidden />
                    <span className="min-w-0 truncate">{node.name}</span>
                  </Button>
                  {children}
                </div>
              )
            }}
            renderFile={({ node, depth }) => {
              const selected = node.path === active.path
              const resolution = node.data.action === 'conflict'
                ? resolutions[node.path]
                : undefined
              const deletionApproved = approvedDeletes.has(node.path)
              const resolved = !!resolution || (node.data.action.startsWith('delete_') && deletionApproved)
              const status = node.data.action === 'conflict'
                ? '冲突'
                : OVERLEAF_ACTION_LABELS[node.data.action]
              const resolutionLabel = resolution === 'local'
                ? '保留本地'
                : resolution === 'remote'
                  ? '保留远端'
                  : resolution === 'skip'
                    ? '跳过'
                    : resolution === 'merge'
                      ? '使用合并结果'
                      : ''
              const label = `${node.path} · ${status}${resolutionLabel
                ? ` · ${resolutionLabel}`
                : ''}${deletionApproved ? ' · 已确认删除' : ''}`
              return (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className={cn(TREE_ROW_CLASS, selected && 'bg-selected text-text')}
                  style={{ paddingInlineStart: `${0.5 + (depth + 1) * 0.875}rem` }}
                  aria-pressed={selected}
                  aria-label={label}
                  title={label}
                  onClick={() => setActivePath(node.path)}
                >
                  <FileIcon fileName={node.name} className={TREE_ICON_CLASS} />
                  <span className="min-w-0 flex-1 truncate">{node.name}</span>
                  <span className={cn('max-w-20 flex-none truncate text-xs', node.data.action === 'conflict'
                    ? 'text-want-text'
                    : 'text-muted')}
                  >
                    {status}
                  </span>
                  {resolved && <Check className="size-3 flex-none text-muted" aria-hidden />}
                </Button>
              )
            }}
          />
        </div>
        {plan.skipped.length > 0 && (
          <p className="border-t border-hairline px-2 py-1.5 text-xs text-muted">
            {'跳过 '}
            {plan.skipped.length}
            {' 项未保存文件'}
          </p>
        )}
      </nav>
      <section className="overleaf-sync-review-content min-h-0 min-w-0">
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
            <h3 className="min-w-0 truncate font-medium text-text" title={active.path}>{active.path}</h3>
            {contextLabel && <p className="text-xs text-muted">{contextLabel}</p>}
          </div>
          <div className="flex flex-none flex-wrap justify-end gap-1.5">
            {choices.map(({ side, label }) => (
              <label
                key={label}
                className={cn('flex min-h-8 cursor-pointer items-center gap-1.5 rounded-md border px-2.5 py-1 text-sm text-text', current === side
                  ? 'border-hairline bg-selected'
                  : 'border-hairline hover:bg-hover')}
              >
                <Radio
                  name={radioId}
                  checked={current === side}
                  onChange={(checked) => {
                    if (checked)
                      onResolve(active.path, side)
                  }}
                  className="shrink-0"
                />
                {label}
              </label>
            ))}
            {deleteAction && (
              <label className="flex min-h-8 cursor-pointer items-center gap-1.5 rounded-md border border-hairline px-2.5 py-1 text-sm text-text hover:bg-hover">
                <Checkbox
                  checked={approvedDeletes.has(active.path)}
                  onChange={checked => onApproveDelete(active.path, checked)}
                  className="shrink-0"
                />
                {active.action === 'delete_remote'
                  ? '确认删除远端'
                  : '确认删除本地'}
              </label>
            )}
          </div>
        </div>
        <PlanFilePreview
          key={`${plan.planId}:${active.path}`}
          paperId={paperId}
          workspaceRoot={workspaceRoot}
          planId={plan.planId}
          path={active.path}
          item={active}
          selected={current === 'merge'}
          onMerge={() => onResolve(active.path, 'merge')}
        />
      </section>
    </div>
  )
}
