import { Button } from '@renderer/components/ui/Button'
import FileIcon from '@renderer/components/ui/FileIcon'
import LatexEditor from '@renderer/features/latex/components/LatexEditor'
import LatexFileTree from '@renderer/features/latex/components/LatexFileTree'
import LatexOverleafSyncPanel from '@renderer/features/latex/components/LatexOverleafSyncPanel'
import LatexPdfPreview from '@renderer/features/latex/components/LatexPdfPreview'
import LatexWorkspaceAssetPreview from '@renderer/features/latex/components/LatexWorkspaceAssetPreview'
import { type PdfPreviewSynctexPoint } from '@renderer/features/latex/components/PdfPreviewPage'
import { type LatexOverleafSyncRunState } from '@renderer/features/latex/lib/overleafSyncRun'
import { cn } from '@renderer/lib/cn'
import { type LatexWorkspacePreviewInfo } from '@shared/lib/latexWorkspacePreview'
import { type LatexImportEntry, type LatexWorkspaceEntry } from '@shared/types'
import {
  AlertCircle,
  ArrowUpRight,
  Check,
  Copy,
  Settings2,
  SquareTerminal,
  X,
} from 'lucide-react'
import { createContext, use, useCallback } from 'react'
import { useStore } from 'zustand'
import { type StoreApi } from 'zustand/vanilla'

/**
 * @description 单个工作区文本文件的编辑状态。
 */
export interface LatexDocumentState {
  content: string
  dirty: boolean
  loading: boolean
  error: string
}

/**
 * @description 单个 LaTeX 文档状态的订阅接口。
 */
export type LatexDocumentStateStore = StoreApi<LatexDocumentState | null>

/**
 * @description LaTeX 工作区中打开的文件标签。
 */
export interface LatexWorkspaceTabItem {
  fileName: string
  previewKind?: LatexWorkspacePreviewInfo['kind']
}

/**
 * @description 编译输出面板中显示的一行日志。
 */
export interface LatexCompileLogLine {
  // 编译器原始日志文本。
  text: string
  // 按日志级别识别的显示类别。
  category: 'error' | 'warning' | 'info' | 'other'
  // 日志位置匹配到的工作区文件。
  fileName?: string
  // 匹配到的源码行号。
  lineNumber?: number
  // 匹配到的源码列号。
  columnNumber?: number
}

/**
 * @description LaTeX 编译工具栏、输出面板与 PDF 预览的独立显示状态。
 */
export interface LatexCompileViewState {
  // 编译流程状态。
  compileState: 'idle' | 'compiling' | 'success' | 'partial' | 'error'
  // 当前编译器输出文本。
  compileLog: string
  // 用于输出面板显示和源码跳转的日志行。
  logLines: LatexCompileLogLine[]
  // 当前预览 PDF 对应的入口文件。
  compiledFile: string
  // 收到新 PDF 后递增，用于刷新预览。
  previewVersion: number
  // 引擎或引擎/宏包目录尚未配置，需要到设置页完成 LaTeX 环境配置。
  needsSetup: boolean
}

/**
 * @description LaTeX 编译视图状态的订阅接口。
 */
export type LatexCompileViewStore = StoreApi<LatexCompileViewState>

/**
 * @description 底部 dock 面板的显示标签。
 */
export type LatexBottomTab = 'output' | 'overleaf'

/**
 * @description LaTeX 工作区编辑面板共用的数据和操作。
 */
export interface LatexWorkspaceContextValue {
  paperId: string
  workspaceRoot: string
  files: LatexWorkspaceEntry[]
  activeFile: string
  // 获取指定文件的独立状态订阅源。
  getDocumentStore: (fileName: string) => LatexDocumentStateStore
  navigationTarget: {
    fileName: string
    lineNumber: number
    columnNumber: number
    requestId: number
  } | null
  clipboardPaths: string[]
  clipboardMode: 'copy' | 'cut' | null
  busy: boolean
  assetPreviewRevision: number
  outputCollapsed: boolean
  // 底部 dock 当前显示的标签。
  bottomTab: LatexBottomTab
  // 切换底部 dock 标签。
  onBottomTabChange: (tab: LatexBottomTab) => void
  // 展开底部区域并显示 Overleaf 同步页签。
  onOpenOverleafPanel: () => void
  // 编辑器有未保存缓冲的工作区相对路径清单（同步计划据此整条跳过）。
  getDirtyFilePaths: () => string[]
  persistDirtyDocuments: () => Promise<boolean>
  // 工作区的 Overleaf 同步运行状态：触发序号与流程阶段，顶栏同步入口与同步面板共用。
  overleafSyncRunStore: StoreApi<LatexOverleafSyncRunState>
  // 同步落地且本地文件变化后重读干净的已开缓冲。
  reconcileDocuments: () => Promise<void>
  onSelect: (fileName: string) => void
  onChange: (fileName: string, value: string) => void
  onCursorOffset: (offset: number) => void
  onCreate: (kind: 'file' | 'directory', targetDirectory: string, name: string) => Promise<boolean>
  onRename: (path: string, newName: string) => Promise<boolean>
  onCopy: (paths: string[], mode: 'copy' | 'cut') => void
  onPaste: (targetDirectory: string) => void
  onDelete: (paths: string[]) => void
  onMove: (sourcePaths: string[], targetDirectory: string) => void
  onImport: (entries: LatexImportEntry[], targetDirectory: string) => void
  onReveal: (entryPath: string) => void
  onCopyLog: () => void
  onNavigate: (entry: LatexCompileLogLine) => void
  onSynctexEdit: (point: PdfPreviewSynctexPoint) => void
  onOpenAppSettings: () => void
  onToggleOutput: () => void
  onOpenSettings: () => void
}

/**
 * @description 为 LaTeX 工作区编辑面板提供共享状态。
 */
export const LatexWorkspaceContext = createContext<LatexWorkspaceContextValue | null>(null)

/**
 * @description 为编译输出与 PDF 预览提供独立的状态订阅源。
 */
export const LatexCompileViewContext = createContext<LatexCompileViewStore | null>(null)

function useLatexWorkspace(): LatexWorkspaceContextValue {
  const value = use(LatexWorkspaceContext)
  if (!value)
    throw new Error('LaTeX workspace context is missing')
  return value
}

function useLatexCompileView<Value>(
  selector: (state: LatexCompileViewState) => Value,
): Value {
  const store = use(LatexCompileViewContext)
  if (!store)
    throw new Error('LaTeX compile view context is missing')
  return useStore(store, selector)
}

export function LatexWorkspaceTab({
  fileName,
  previewKind,
  title,
  active,
  onActivate,
  onClose,
}: {
  fileName: string
  previewKind?: LatexWorkspaceTabItem['previewKind']
  title: string
  active: boolean
  onActivate: () => void
  onClose: () => void
}) {
  const context = useLatexWorkspace()
  const baseName = fileName.slice(fileName.lastIndexOf('/') + 1)
  const dirty = useStore(
    context.getDocumentStore(fileName),
    document => !previewKind && document?.dirty === true,
  )

  return (
    <div className={cn('latex-workspace-tab', active && 'is-active')}>
      <FileIcon fileName={baseName} size={14} className="flex-none text-accent" />
      <button
        type="button"
        aria-current={active ? 'page' : undefined}
        className="latex-workspace-tab-title"
        title={fileName}
        onClick={onActivate}
      >
        <span className="truncate">{title}</span>
      </button>
      <button
        type="button"
        data-tab-close
        className={cn('latex-workspace-tab-close', dirty && 'is-dirty')}
        aria-label={`关闭 ${title}`}
        title={`关闭 ${title}`}
        onPointerDown={event => event.stopPropagation()}
        onClick={(event) => {
          event.stopPropagation()
          onClose()
        }}
      >
        {dirty
          ? <span className="latex-workspace-tab-dirty" />
          : <X size={13} />}
      </button>
    </div>
  )
}

export function LatexWorkspaceHeaderActions() {
  const context = useLatexWorkspace()
  return (
    <div className="flex h-full flex-none items-center gap-1 px-1">
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        aria-label={context.outputCollapsed ? '展开编译输出' : '折叠编译输出'}
        aria-expanded={!context.outputCollapsed}
        title={context.outputCollapsed ? '展开编译输出' : '折叠编译输出'}
        onClick={context.onToggleOutput}
      >
        <SquareTerminal />
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        aria-label="LaTeX 设置"
        title="LaTeX 设置"
        onClick={context.onOpenSettings}
      >
        <Settings2 />
      </Button>
    </div>
  )
}

export function LatexSourcePanel({ fileName }: { fileName: string }) {
  const context = useLatexWorkspace()
  const document = useStore(context.getDocumentStore(fileName), value => value)
  const onChange = useCallback(
    (value: string) => context.onChange(fileName, value),
    [context, fileName],
  )
  if (!document || document.loading) {
    return <div className="latex-workspace-message">正在读取文本…</div>
  }
  if (document.error) {
    return (
      <div className="latex-workspace-message text-danger-text">
        <AlertCircle size={16} />
        <span>{document.error}</span>
      </div>
    )
  }
  return (
    <LatexEditor
      fileName={fileName}
      value={document.content}
      onChange={onChange}
      onCursorOffset={context.onCursorOffset}
      navigationTarget={context.navigationTarget}
    />
  )
}

export function LatexAssetPreviewPanel({ fileName }: { fileName: string }) {
  const context = useLatexWorkspace()
  return (
    <LatexWorkspaceAssetPreview
      paperId={context.paperId}
      workspaceRoot={context.workspaceRoot}
      fileName={fileName}
      refreshKey={context.assetPreviewRevision}
    />
  )
}

export function LatexFilesPanel() {
  const context = useLatexWorkspace()
  return (
    <LatexFileTree
      paperId={context.paperId}
      workspaceRoot={context.workspaceRoot}
      files={context.files}
      activeFile={context.activeFile}
      clipboardPaths={context.clipboardPaths}
      clipboardMode={context.clipboardMode}
      busy={context.busy}
      onSelect={context.onSelect}
      onCreate={context.onCreate}
      onRename={context.onRename}
      onCopy={context.onCopy}
      onPaste={context.onPaste}
      onDelete={context.onDelete}
      onMove={context.onMove}
      onImport={context.onImport}
      onReveal={context.onReveal}
    />
  )
}

export function LatexBottomDockPanel() {
  const context = useLatexWorkspace()
  const compileState = useLatexCompileView(state => state.compileState)
  const hasLog = useLatexCompileView(state => Boolean(state.compileLog))
  const needsSetup = useLatexCompileView(state => state.needsSetup)
  const bottomTab = context.bottomTab
  const statusLabel = {
    idle: '',
    compiling: '',
    success: '完成',
    partial: '有错误，已生成 PDF',
    error: '失败',
  }[compileState]
  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden rounded-lg border border-hairline bg-panel">
      <div className="flex h-8 flex-none items-center justify-between border-b border-hairline bg-panel-soft px-3 text-xs text-muted">
        <div className="flex items-center gap-0.5">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className={cn('h-6 px-2 text-xs', bottomTab === 'output'
              ? 'bg-accent/10 text-accent'
              : 'text-muted')}
            onClick={() => context.onBottomTabChange('output')}
          >
            编译输出
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className={cn('h-6 px-2 text-xs', bottomTab === 'overleaf'
              ? 'bg-accent/10 text-accent'
              : 'text-muted')}
            onClick={() => context.onBottomTabChange('overleaf')}
          >
            Overleaf 同步
          </Button>
        </div>
        {bottomTab === 'output'
          ? (
              <div className="flex items-center gap-2">
                <span className="flex items-center gap-1">
                  {compileState === 'success'
                    ? <Check size={13} className="text-green" />
                    : null}
                  {compileState === 'error'
                    ? <AlertCircle size={13} className="text-danger-text" />
                    : null}
                  {compileState === 'partial'
                    ? <AlertCircle size={13} className="text-want-text" />
                    : null}
                  {statusLabel}
                </span>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  disabled={!hasLog}
                  onClick={context.onCopyLog}
                  aria-label="复制编译输出"
                  title="复制编译输出"
                >
                  <Copy />
                </Button>
              </div>
            )
          : null}
      </div>
      {!context.outputCollapsed && bottomTab === 'output'
        ? <LatexCompileOutputBody needsSetup={needsSetup} />
        : null}
      <div className={cn(bottomTab === 'overleaf'
        ? 'contents'
        : 'hidden')}
      >
        <LatexOverleafSyncPanel
          paperId={context.paperId}
          workspaceRoot={context.workspaceRoot}
          getDirtyFilePaths={context.getDirtyFilePaths}
          persistDirtyDocuments={context.persistDirtyDocuments}
          syncRunStore={context.overleafSyncRunStore}
          onLocalChanged={context.reconcileDocuments}
          onOpenPanel={context.onOpenOverleafPanel}
          onOpenSettings={context.onOpenSettings}
        />
      </div>
    </div>
  )
}

/**
 * @description 编译输出正文：日志行与引擎配置引导，头部状态由 dock 头部承担。
 */
function LatexCompileOutputBody({ needsSetup }: { needsSetup: boolean }) {
  const context = useLatexWorkspace()
  const logLines = useLatexCompileView(state => state.logLines)
  const compileLog = useLatexCompileView(state => state.compileLog)
  return (
    <>
      <pre className="min-h-0 flex-1 overflow-auto px-3 py-2 font-mono text-[11px] leading-4 wrap-break-word whitespace-pre-wrap text-muted select-text">
        {needsSetup
          ? '尚未安装 Tectonic 引擎或尚未配置引擎/宏包目录。请前往 设置 → LaTeX 完成配置后重新编译。'
          : !compileLog
              ? '等待编译。'
              : logLines.map((entry, entryIndex) => {
                  return (
                    <span
                      // eslint-disable-next-line react/no-array-index-key -- Tectonic 日志存在大量空行，纯内容 key 会成批碰撞；纯列表重渲，索引 key 无身份丢失问题。
                      key={`${entryIndex}:${entry.fileName ?? ''}:${entry.lineNumber ?? ''}:${entry.columnNumber ?? ''}:${entry.category}:${entry.text}`}
                      className={cn('block min-h-4', {
                        'text-danger-text': entry.category === 'error',
                        'text-want-text': entry.category === 'warning',
                        'text-accent': entry.category === 'info',
                        'text-muted': entry.category === 'other',
                      })}
                    >
                      {entry.fileName && entry.lineNumber
                        ? (
                            <Button
                              type="button"
                              variant="ghost"
                              onClick={() => context.onNavigate(entry)}
                              title={`跳转到 ${entry.fileName}:${entry.lineNumber}`}
                              className="block h-auto w-full justify-start gap-0 rounded-none p-0 text-left [font-size:inherit] wrap-break-word whitespace-pre-wrap text-inherit underline decoration-dotted underline-offset-2 hover:bg-transparent hover:text-inherit hover:decoration-solid"
                            >
                              {entry.text || '\u00A0'}
                            </Button>
                          )
                        : entry.text || '\u00A0'}
                    </span>
                  )
                })}
      </pre>
      {needsSetup
        ? (
            <div className="flex flex-none items-center gap-2 border-t border-hairline px-3 py-2">
              <Button type="button" size="sm" onClick={context.onOpenAppSettings}>
                <ArrowUpRight />
                前往设置
              </Button>
            </div>
          )
        : null}
    </>
  )
}

export function LatexPreviewPanel() {
  const context = useLatexWorkspace()
  const compiledFile = useLatexCompileView(state => state.compiledFile)
  const previewVersion = useLatexCompileView(state => state.previewVersion)
  return (
    <div className="h-full min-h-0 overflow-hidden bg-panel">
      <LatexPdfPreview
        paperId={context.paperId}
        workspaceRoot={context.workspaceRoot}
        entryFile={compiledFile}
        version={previewVersion}
        onSynctexEdit={context.onSynctexEdit}
      />
    </div>
  )
}
