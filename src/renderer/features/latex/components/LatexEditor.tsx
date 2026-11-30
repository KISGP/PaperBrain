import Editor, { loader } from '@monaco-editor/react'
import * as monaco from 'monaco-editor/editor/editor.api.js'
import EditorWorker from 'monaco-editor/editor/editor.worker.js?worker'
import { memo, useCallback, useEffect, useRef, useState } from 'react'
import { registerContextMenuSelectionProvider } from '@/lib/appContextMenu'

const monacoWindow = window as typeof window & {
  MonacoEnvironment?: { getWorker: (_moduleId: string, _label: string) => Worker }
}
monacoWindow.MonacoEnvironment = {
  getWorker: () => new EditorWorker(),
}
loader.config({ monaco })

const LATEX_EDITOR_OPTIONS: monaco.editor.IStandaloneEditorConstructionOptions = {
  automaticLayout: true,
  contextmenu: false,
  fontSize: 13,
  minimap: { enabled: false },
  scrollBeyondLastLine: false,
  tabSize: 2,
  wordWrap: 'on',
  padding: { top: 12, bottom: 12 },
}
const LATEX_LANGUAGE_EXTENSIONS = ['.tex', '.bib', '.sty', '.cls', '.bst'] as const

/**
 * @description 释放指定 LaTeX 文件保留的 Monaco 文本模型。
 * @param fileName 工作区内的文件路径。
 */
export function disposeLatexEditorModel(fileName: string): void {
  monaco.editor.getModel(monaco.Uri.parse(fileName))?.dispose()
}

function configureLatexLanguage(instance: typeof monaco): void {
  if (instance.languages.getLanguages().some(language => language.id === 'latex'))
    return
  instance.languages.register({
    id: 'latex',
    extensions: [...LATEX_LANGUAGE_EXTENSIONS],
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

/**
 * @description Monaco 文本编辑器：使用本地 ESM 与 Web Worker，不访问运行时 CDN。
 */
function LatexEditor({
  fileName,
  value,
  onChange,
  navigationTarget,
}: {
  fileName: string
  value: string
  onChange: (value: string) => void
  navigationTarget: {
    fileName: string
    lineNumber: number
    columnNumber: number
    requestId: number
  } | null
}) {
  const [editorInstance, setEditorInstance] = useState<monaco.editor.IStandaloneCodeEditor | null>(null)
  const handledNavigationRef = useRef(0)
  const [theme, setTheme] = useState(() =>
    document.documentElement.dataset.theme === 'dark'
      ? 'vs-dark'
      : 'vs',
  )
  const handleChange = useCallback((next: string | undefined) => {
    onChange(next ?? '')
  }, [onChange])
  const language = LATEX_LANGUAGE_EXTENSIONS.some(extension => fileName.toLowerCase().endsWith(extension))
    ? 'latex'
    : 'plaintext'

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
    if (!editorInstance)
      return
    return registerContextMenuSelectionProvider((target) => {
      const editorNode = editorInstance.getDomNode()
      if (!(target instanceof Node) || !editorNode?.contains(target))
        return null
      const selection = editorInstance.getSelection()
      const model = editorInstance.getModel()
      return selection && model
        ? model.getValueInRange(selection)
        : ''
    })
  }, [editorInstance])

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
      height="100%"
      path={fileName}
      language={language}
      theme={theme}
      value={value}
      beforeMount={configureLatexLanguage}
      onMount={setEditorInstance}
      onChange={handleChange}
      keepCurrentModel
      options={LATEX_EDITOR_OPTIONS}
    />
  )
}

export default memo(LatexEditor)
