import Editor, { loader } from '@monaco-editor/react'
import * as monaco from 'monaco-editor/editor/editor.api.js'
import EditorWorker from 'monaco-editor/editor/editor.worker.js?worker'
import { useCallback, useEffect, useState } from 'react'

const monacoWindow = window as typeof window & {
  MonacoEnvironment?: { getWorker: (_moduleId: string, _label: string) => Worker }
}
monacoWindow.MonacoEnvironment = {
  getWorker: () => new EditorWorker(),
}
loader.config({ monaco })

/**
 * @description Markdown 源码编辑器属性。
 */
interface Props {
  // 当前 Markdown 文本。
  value: string
  // 源码更新回调。
  onChange: (value: string) => void
  // 编辑器失焦回调。
  onBlur: () => void
}

/**
 * @description 使用本地 Monaco Worker 编辑 Markdown 源码。
 */
export default function MarkdownSourceEditor({ value, onChange, onBlur }: Props) {
  const [theme, setTheme] = useState(() =>
    document.documentElement.dataset.theme === 'dark'
      ? 'vs-dark'
      : 'vs',
  )
  const handleChange = useCallback(
    (next: string | undefined) => onChange(next ?? ''),
    [onChange],
  )
  const handleMount = useCallback(
    (editor: monaco.editor.IStandaloneCodeEditor) => {
      editor.onDidBlurEditorText(onBlur)
      editor.focus()
    },
    [onBlur],
  )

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

  return (
    <Editor
      height="100%"
      language="markdown"
      theme={theme}
      value={value}
      onChange={handleChange}
      onMount={handleMount}
      options={{
        automaticLayout: true,
        contextmenu: false,
        fontSize: 13,
        lineNumbers: 'on',
        minimap: { enabled: false },
        scrollBeyondLastLine: false,
        tabSize: 2,
        wordWrap: 'on',
        padding: { top: 12, bottom: 12 },
      }}
    />
  )
}
