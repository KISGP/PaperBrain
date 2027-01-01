import { Button } from '@renderer/components/ui/Button'
import ButtonGroup from '@renderer/components/ui/ButtonGroup'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@renderer/components/ui/Tooltip'
import { type LatexCompileViewStore } from '@renderer/features/latex/components/LatexDockviewPanels'
import { cn } from '@renderer/lib/cn'
import { LatexPreviewToolbar as skin } from '@renderer/themes/parts/latex'
import Surface from '@renderer/themes/Surface'
import {
  Download,
  LoaderCircle,
  Play,
  RefreshCw,
  Save,
  Square,
  SquareTerminal,
} from 'lucide-react'
import { useState } from 'react'
import { useStore } from 'zustand'

/**
 * @description PDF 预览工具栏接收的工作区操作和显示状态存储。
 */
interface LatexPreviewToolbarProps {
  store: LatexCompileViewStore
  manualEntry: string
  loading: boolean
  // Overleaf 同步进行中（含确认弹窗挂起）：同步入口禁用并显示进行中。
  syncBusy: boolean
  syncLabel: string
  onCompile: () => void
  onCancel: () => void
  outputOpen: boolean
  onToggleOutput: () => void
  onSave: () => void
  onSaveAs: () => Promise<void>
  onSync: () => void
  expanded: boolean
  onCompare: () => void
}

export function LatexToolButton({ label, side = 'left', ...props }: React.ComponentProps<typeof Button> & { label: string, side?: 'left' | 'right' }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button type="button" variant="ghost" size="icon-sm" aria-label={label} {...props} />
      </TooltipTrigger>
      <TooltipContent side={side}>{label}</TooltipContent>
    </Tooltip>
  )
}

export function LatexPreviewToolbar({
  store,
  manualEntry,
  loading,
  syncBusy,
  syncLabel,
  onCompile,
  onCancel,
  outputOpen,
  onToggleOutput,
  onSave,
  onSaveAs,
  onSync,
  expanded,
  onCompare,
}: LatexPreviewToolbarProps) {
  const compileState = useStore(store, state => state.compileState)
  const needsSetup = useStore(store, state => state.needsSetup)
  const errorCount = useStore(store, state => state.compileState === 'error' || state.compileState === 'partial'
    ? state.logLines.filter(line => line.category === 'error').length
    : 0)
  const issue = needsSetup
    ? '请配置 LaTeX 环境'
    : errorCount
      ? `${errorCount} 个错误`
      : ''
  const compiledFile = useStore(store, state => state.compiledFile)
  const previewVersion = useStore(store, state => state.previewVersion)
  const [savingAs, setSavingAs] = useState(false)
  const compileLabel = {
    idle: '编译',
    compiling: '正在编译',
    success: '编译完成',
    partial: '编译有错误',
    error: '编译失败',
  }[compileState]

  return (
    <TooltipProvider>
      <ButtonGroup size="lg" vertical aria-label="论文操作" className="latex-tools">
        <Surface variant="toolbar" />
        {compileState === 'compiling'
          ? (
              <LatexToolButton label="取消编译" onClick={onCancel} className={skin.LatexToolButton}>
                <Square />
              </LatexToolButton>
            )
          : (
              <LatexToolButton
                label={manualEntry ? '编译' : '工作区根目录需要有 main.tex'}
                disabled={!manualEntry || loading}
                onClick={onCompile}
              >
                <Play />
              </LatexToolButton>
            )}
        <LatexToolButton
          className="relative"
          label={`${outputOpen ? '收起' : '展开'}编译输出${issue
            ? ` · ${issue}`
            : compileState === 'idle'
              ? ''
              : ` · ${compileLabel}`}`}
          aria-expanded={outputOpen}
          aria-pressed={outputOpen}
          onClick={onToggleOutput}
        >
          <SquareTerminal className={cn(compileState === 'success' && skin.SquareTerminal, (compileState === 'error' || compileState === 'partial') && skin.SquareTerminal2)} />
          {(needsSetup || compileState === 'error' || compileState === 'partial') && (
            <span className="latex-error-count" aria-hidden="true">
              {errorCount > 99
                ? '99+'
                : errorCount || '!'}
            </span>
          )}
        </LatexToolButton>
        <LatexToolButton label="PDF 预览" onClick={onCompare} aria-pressed={expanded}>
          <img src="./assets/pdf.svg" alt="" className={skin.img} draggable={false} />
        </LatexToolButton>
        <LatexToolButton label="保存 PDF 到附件" disabled={!compiledFile || previewVersion < 1} onClick={onSave}>
          <Save />
        </LatexToolButton>
        <LatexToolButton
          label="PDF 另存为"
          disabled={!compiledFile || previewVersion < 1 || savingAs}
          onClick={() => {
            setSavingAs(true)
            void onSaveAs().finally(() => setSavingAs(false))
          }}
        >
          <Download />
        </LatexToolButton>
        <LatexToolButton label={`Overleaf 同步 · ${syncLabel}`} aria-disabled={syncBusy} onClick={syncBusy ? undefined : onSync}>
          {syncBusy
            ? <LoaderCircle className={skin.LoaderCircle} />
            : <RefreshCw />}
        </LatexToolButton>
      </ButtonGroup>
    </TooltipProvider>
  )
}
