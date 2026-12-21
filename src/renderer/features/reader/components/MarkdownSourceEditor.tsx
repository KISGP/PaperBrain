import Editor from '@monaco-editor/react'
import { ensureMonacoConfigured, suppressMonacoFindCloseHover } from '@renderer/lib/monaco'
import { type editor as monacoEditor } from 'monaco-editor'
import { useCallback, useEffect, useState } from 'react'

ensureMonacoConfigured()

/**
 * @description 阅读窗源码编辑器属性。
 */
interface Props {
  // 当前源码文本。
  value: string
  // Monaco 语言标识，默认使用 Markdown。
  language?: string
  // 当前临时缩放倍率。
  zoomScale: number
  // 源码更新回调。
  onChange: (value: string) => void
  // 编辑器失焦回调。
  onBlur: () => void
}

/**
 * @description 使用本地 Monaco Worker 编辑阅读窗附件源码。
 */
export default function MarkdownSourceEditor({ value, language = 'markdown', zoomScale, onChange, onBlur }: Props) {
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
    (editor: monacoEditor.IStandaloneCodeEditor) => {
      suppressMonacoFindCloseHover(editor)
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
      language={language}
      theme={theme}
      value={value}
      onChange={handleChange}
      onMount={handleMount}
      options={{
        automaticLayout: true,
        contextmenu: false,
        fontSize: Math.max(1, Math.round(13 * zoomScale)),
        lineNumbers: 'on',
        minimap: { enabled: false },
        mouseWheelZoom: false,
        scrollBeyondLastLine: false,
        tabSize: 2,
        wordWrap: 'on',
        padding: { top: 12, bottom: 12 },
      }}
    />
  )
}
