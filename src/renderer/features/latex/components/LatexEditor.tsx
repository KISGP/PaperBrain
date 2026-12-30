import Editor from '@monaco-editor/react'
import { registerLatexEditorShortcuts } from '@renderer/features/latex/lib/latexEditorShortcuts'
import { type ImportImages, registerImageDrop } from '@renderer/features/latex/lib/latexImageDrop'
import { ensureLatexProvidersRegistered } from '@renderer/features/latex/lib/latexProviders'
import { useLatexShortcuts } from '@renderer/features/latex/store/shortcuts'
import { ensureMonacoConfigured, suppressMonacoFindCloseHover } from '@renderer/lib/monaco'
import { queryClient } from '@renderer/lib/queryClient'
import { saveSetting } from '@renderer/lib/settings'
import { useThemeLayout } from '@renderer/themes/layout'
import { isLatexSourceFile, LATEX_SOURCE_EXTENSIONS } from '@shared/lib/latexSources'
import { useQuery } from '@tanstack/react-query'
import * as monaco from 'monaco-editor'
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { create } from 'zustand'
import LatexCursorPreview, { type PreviewWorkspace } from './LatexCursorPreview'
import { type LatexCompileLogLine } from './LatexDockviewPanels'

ensureMonacoConfigured()

export const EDITOR_ZOOM = {
  min: 50,
  max: 200,
  step: 10,
  default: 100,
} as const

const usePendingZoom = create<number | null>(() => null)
let zoomTimer: number | undefined
let savingZoom = false

/**
 * @description 同一窗口的工作区共享待保存比例，串行写入以免早先的请求覆盖新值。
 */
export async function flushEditorZoom(): Promise<void> {
  window.clearTimeout(zoomTimer)
  zoomTimer = undefined
  const value = usePendingZoom.getState()
  if (value === null || savingZoom)
    return
  savingZoom = true
  try {
    await saveSetting({ latexEditorZoom: value })
  }
  finally {
    savingZoom = false
    if (usePendingZoom.getState() === value)
      usePendingZoom.setState(null)
    else if (zoomTimer === undefined)
      void flushEditorZoom()
  }
}

function changeEditorZoom(next: number) {
  usePendingZoom.setState(next)
  window.clearTimeout(zoomTimer)
  zoomTimer = window.setTimeout(() => void flushEditorZoom(), 300)
}

/**
 * @description 从共享配置读取 LaTeX 编辑器缩放比例，统一计算正文和设置预览的尺寸。
 */
export function useLatexEditorZoom() {
  // 独立阅读器没有挂载 QueryClientProvider，显式复用设置保存时刷新的客户端。
  const { data, isLoading } = useQuery({
    queryKey: ['config'],
    queryFn: () => window.api.getConfig(),
    select: settings => settings.latexEditorZoom,
    retry: false,
  }, queryClient)
  const saved = typeof data === 'number' && data >= EDITOR_ZOOM.min && data <= EDITOR_ZOOM.max && data % EDITOR_ZOOM.step === 0
    ? data
    : EDITOR_ZOOM.default
  const zoom = usePendingZoom() ?? saved
  return {
    changeEditorZoom,
    zoom,
    isLoading,
    fontSize: 15 * zoom / 100,
    lineHeight: Math.round(24 * zoom / 100),
  }
}

const LATEX_EDITOR_OPTIONS: monaco.editor.IStandaloneEditorConstructionOptions = {
  automaticLayout: true,
  contextmenu: true,
  mouseWheelZoom: false,
  showFoldingControls: 'always',
  lineDecorationsWidth: 20,
  renderLineHighlight: 'none',
  minimap: { enabled: false },
  scrollBeyondLastLine: false,
  tabSize: 2,
  cursorSurroundingLines: 3,
}

let latexCommentsConfigured = false
const models = new Map<string, string>()

function modelPath(name: string): string {
  let path = models.get(name)
  if (!path) {
    path = Array.from(models.values()).includes(name)
      ? `${name}?document=${crypto.randomUUID()}`
      : name
    models.set(name, path)
  }
  return path
}

/**
 * @description 迁移路径映射，沿用原有 Monaco 模型与撤销栈。
 */
export function moveLatexModel(moves: Map<string, string>): void {
  const previous = new Map(models)
  for (const from of moves.keys())
    models.delete(from)
  for (const [from, to] of moves) {
    const model = previous.get(from)
    if (model)
      models.set(to, model)
  }
}

/**
 * @description 释放指定 LaTeX 文件保留的 Monaco 文本模型。
 * @param fileName 工作区内的文件路径。
 */
export function disposeLatexEditorModel(fileName: string): void {
  const path = models.get(fileName)
  if (path)
    monaco.editor.getModel(monaco.Uri.parse(path))?.dispose()
  models.delete(fileName)
}

function configureLatexLanguage(instance: typeof monaco): void {
  if (!instance.languages.getLanguages().some(language => language.id === 'latex')) {
    instance.languages.register({
      id: 'latex',
      extensions: LATEX_SOURCE_EXTENSIONS.map(extension => `.${extension}`),
    })
    instance.languages.setMonarchTokensProvider('latex', {
      defaultToken: '',
      tokenizer: {
        root: [
          [/%.*$/, 'comment'],
          [/\\[a-z@]+/i, 'keyword'],
          [/\\./, 'keyword'],
          [/\$+/, 'number'],
          [/[{}[\]]/, 'delimiter.bracket'],
        ],
      },
    })
  }
  if (!latexCommentsConfigured) {
    instance.languages.setLanguageConfiguration('latex', {
      comments: { lineComment: '%' },
    })
    latexCommentsConfigured = true
  }
  ensureLatexProvidersRegistered()
}

/**
 * @description Monaco 文本编辑器：使用本地 ESM 与 Web Worker，不访问运行时 CDN。
 */
function LatexEditor({
  focused,
  folding,
  lineNumbers,
  wordWrap,
  cursorAnimation,
  diagnostics,
  fileName,
  value,
  onChange,
  onCursorOffset,
  onTabsHiddenChange,
  navigationTarget,
  onImportImages,
  ...workspace
}: PreviewWorkspace & {
  onImportImages: ImportImages
  focused: boolean
  folding: boolean
  lineNumbers: boolean
  wordWrap: boolean
  cursorAnimation: boolean
  diagnostics?: LatexCompileLogLine[]
  fileName: string
  value: string
  onChange: (value: string) => void
  onCursorOffset?: (offset: number) => void
  onTabsHiddenChange?: (hidden: boolean) => void
  navigationTarget: {
    fileName: string
    lineNumber: number
    columnNumber: number
    requestId: number
  } | null
}) {
  const [editorInstance, setEditorInstance] = useState<monaco.editor.IStandaloneCodeEditor | null>(null)
  const { files, paperId, workspaceRoot } = workspace
  useEffect(() => {
    if (!editorInstance || !onTabsHiddenChange)
      return
    let previousScrollTop = editorInstance.getScrollTop()
    const listener = editorInstance.onDidScrollChange(({ scrollTopChanged, scrollTop }) => {
      if (!scrollTopChanged)
        return
      onTabsHiddenChange(scrollTop > 0 && scrollTop > previousScrollTop)
      previousScrollTop = scrollTop
    })
    return () => listener.dispose()
  }, [editorInstance, onTabsHiddenChange])
  useEffect(() => {
    const model = editorInstance?.getModel()
    if (!model || !diagnostics)
      return
    const markers: monaco.editor.IMarkerData[] = []
    for (const { category, fileName: path, lineNumber, columnNumber, text } of diagnostics) {
      if (category !== 'error' || path !== fileName || !lineNumber || lineNumber > model.getLineCount())
        continue
      const end = model.getLineMaxColumn(lineNumber)
      markers.push({
        severity: monaco.MarkerSeverity.Error,
        message: text,
        startLineNumber: lineNumber,
        startColumn: Math.min(columnNumber || 1, end),
        endLineNumber: lineNumber,
        endColumn: end,
      })
    }
    if (!markers.length)
      return
    monaco.editor.setModelMarkers(model, 'latex-compile', markers)
    return () => {
      if (!model.isDisposed())
        monaco.editor.setModelMarkers(model, 'latex-compile', [])
    }
  }, [diagnostics, editorInstance, fileName])
  useEffect(() => {
    if (editorInstance && /\.tex$/i.test(fileName))
      return registerImageDrop(editorInstance, files, paperId, workspaceRoot, onImportImages)
  }, [
    editorInstance,
    files,
    paperId,
    workspaceRoot,
    fileName,
    onImportImages,
  ])
  const { fontSize, lineHeight, zoom, isLoading } = useLatexEditorZoom()
  useEffect(() => {
    const node = editorInstance?.getDomNode()
    if (!node)
      return
    let accumulated = 0
    let lastTime = 0
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey || event.defaultPrevented || !event.deltaY)
        return
      event.preventDefault()
      event.stopPropagation()
      if (isLoading)
        return
      // 触控板会连续发送很小的像素增量，累积后再调整一档。
      if (event.timeStamp - lastTime > 180 || accumulated * event.deltaY < 0)
        accumulated = 0
      lastTime = event.timeStamp
      accumulated += event.deltaY
      if (event.deltaMode === 0 && Math.abs(accumulated) < 40)
        return
      accumulated = 0
      const current = usePendingZoom.getState() ?? zoom
      const next = current - Math.sign(event.deltaY) * EDITOR_ZOOM.step
      if (next >= EDITOR_ZOOM.min && next <= EDITOR_ZOOM.max)
        changeEditorZoom(next)
    }
    node.addEventListener('wheel', onWheel, { capture: true, passive: false })
    return () => node.removeEventListener('wheel', onWheel, true)
  }, [editorInstance, isLoading, zoom])
  const { editorPaddingTop } = useThemeLayout().latex
  const options = useMemo<monaco.editor.IStandaloneEditorConstructionOptions>(() => ({
    ...LATEX_EDITOR_OPTIONS,
    padding: { top: editorPaddingTop, bottom: 20 },
    fontSize,
    lineHeight,
    folding,
    lineNumbers: lineNumbers ? 'on' : 'off',
    wordWrap: wordWrap ? 'on' : 'off',
    cursorSmoothCaretAnimation: cursorAnimation ? 'on' : 'off',
  }), [
    editorPaddingTop,
    cursorAnimation,
    folding,
    lineNumbers,
    wordWrap,
    fontSize,
    lineHeight,
  ])
  useEffect(() => {
    if (!editorInstance || !focused)
      return
    const marks = editorInstance.createDecorationsCollection()
    const update = () => {
      const model = editorInstance.getModel()
      const position = editorInstance.getPosition()
      if (!model || !position)
        return
      const line = position.lineNumber
      let start = line
      let end = line
      const count = model.getLineCount()
      while (start > 1 && model.getLineFirstNonWhitespaceColumn(start - 1))
        start--
      while (end < count && model.getLineFirstNonWhitespaceColumn(end + 1))
        end++
      const dim = (a: number, b: number) => ({
        range: new monaco.Range(a, 1, b, model.getLineMaxColumn(b)),
        options: { inlineClassName: 'latex-dim-line' },
      })
      const ranges: monaco.editor.IModelDeltaDecoration[] = []
      if (start > 1)
        ranges.push(dim(1, start - 1))
      if (end < count)
        ranges.push(dim(end + 1, count))
      marks.set(ranges)
    }
    update()
    const listener = editorInstance.onDidChangeCursorPosition(update)
    return () => {
      listener.dispose()
      marks.clear()
    }
  }, [editorInstance, focused])
  const shortcuts = useLatexShortcuts()
  const handledNavigationRef = useRef(0)
  const onCursorOffsetRef = useRef(onCursorOffset)
  onCursorOffsetRef.current = onCursorOffset
  const [theme, setTheme] = useState(() =>
    document.documentElement.dataset.theme === 'dark'
      ? 'vs-dark'
      : 'vs',
  )
  const handleChange = useCallback((next: string | undefined) => {
    onChange(next ?? '')
  }, [onChange])
  const language = isLatexSourceFile(fileName)
    ? 'latex'
    : 'plaintext'

  useEffect(() => {
    if (!editorInstance || language !== 'latex' || !shortcuts.ready)
      return
    return registerLatexEditorShortcuts(editorInstance, shortcuts.diff)
  }, [editorInstance, language, shortcuts])

  useEffect(() => {
    const observer = new MutationObserver(() => {
      setTheme(document.documentElement.dataset.theme === 'dark'
        ? 'vs-dark'
        : 'vs')
    })
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme'],
    })
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    if (
      !editorInstance
      || !navigationTarget
      || navigationTarget.fileName !== fileName
      || navigationTarget.requestId === handledNavigationRef.current
    ) {
      return
    }
    const model = editorInstance.getModel()
    if (!model)
      return
    handledNavigationRef.current = navigationTarget.requestId
    const lineNumber = Math.min(
      Math.max(navigationTarget.lineNumber, 1),
      model.getLineCount(),
    )
    const column = Math.min(
      Math.max(navigationTarget.columnNumber, 1),
      model.getLineMaxColumn(lineNumber),
    )
    editorInstance.setPosition({ lineNumber, column })
    editorInstance.revealLineInCenter(lineNumber)
    editorInstance.focus()
  }, [editorInstance, fileName, navigationTarget])

  return (
    <>
      {editorInstance && language === 'latex' && <LatexCursorPreview key={fileName} editor={editorInstance} fileName={fileName} {...workspace} />}
      <Editor
        className="[--vscode-cornerRadius-large:var(--radius-md)] [--vscode-cornerRadius-medium:var(--radius-sm)]"
        height="100%"
        path={modelPath(fileName)}
        language={language}
        theme={theme}
        value={value}
        beforeMount={configureLatexLanguage}
        onMount={(editor) => {
          suppressMonacoFindCloseHover(editor)
          setEditorInstance(editor)
          editor.onDidChangeCursorPosition((event) => {
            const offset = editor.getModel()?.getOffsetAt(event.position)
            if (offset !== undefined)
              onCursorOffsetRef.current?.(offset)
          })
        }}
        onChange={handleChange}
        keepCurrentModel
        options={options}
      />
    </>
  )
}

export default memo(LatexEditor)
