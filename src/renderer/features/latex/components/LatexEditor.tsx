import Editor from '@monaco-editor/react'
import { registerLatexEditorShortcuts } from '@renderer/features/latex/lib/latexEditorShortcuts'
import { ensureLatexProvidersRegistered } from '@renderer/features/latex/lib/latexProviders'
import { useLatexShortcuts } from '@renderer/features/latex/store/shortcuts'
import { ensureMonacoConfigured, suppressMonacoFindCloseHover } from '@renderer/lib/monaco'
import { isLatexSourceFile, LATEX_SOURCE_EXTENSIONS } from '@shared/lib/latexSources'
import * as monaco from 'monaco-editor'
import { memo, useCallback, useEffect, useRef, useState } from 'react'

ensureMonacoConfigured()

const LATEX_EDITOR_OPTIONS: monaco.editor.IStandaloneEditorConstructionOptions = {
  automaticLayout: true,
  contextmenu: true,
  cursorSmoothCaretAnimation: 'on',
  fontSize: 13,
  minimap: { enabled: false },
  scrollBeyondLastLine: false,
  tabSize: 2,
  wordWrap: 'on',
  padding: { top: 12, bottom: 12 },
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
  fileName,
  value,
  onChange,
  onCursorOffset,
  navigationTarget,
}: {
  fileName: string
  value: string
  onChange: (value: string) => void
  onCursorOffset?: (offset: number) => void
  navigationTarget: {
    fileName: string
    lineNumber: number
    columnNumber: number
    requestId: number
  } | null
}) {
  const [editorInstance, setEditorInstance] = useState<monaco.editor.IStandaloneCodeEditor | null>(null)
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
      options={LATEX_EDITOR_OPTIONS}
    />
  )
}

export default memo(LatexEditor)
