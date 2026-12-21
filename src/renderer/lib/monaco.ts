import { loader } from '@monaco-editor/react'
import * as monaco from 'monaco-editor'
import EditorWorker from 'monaco-editor/editor/editor.worker.js?worker'

const monacoWindow = window as typeof window & {
  MonacoEnvironment?: { getWorker: (_moduleId: string, _label: string) => Worker }
}

let configured = false

/**
 * @description 初始化本地 Monaco 实例与 Web Worker，确保所有编辑器实例不访问远端 CDN。
 */
export function ensureMonacoConfigured(): void {
  if (configured)
    return
  configured = true
  monacoWindow.MonacoEnvironment = {
    getWorker: () => new EditorWorker(),
  }
  loader.config({ monaco })
}

/**
 * @description 避免查找条关闭按钮的悬浮提示拦截鼠标点击，保留按钮的键盘操作和可访问名称。
 * @param editor 需要处理查找条的编辑器实例。
 */
export function suppressMonacoFindCloseHover(editor: monaco.editor.ICodeEditor | monaco.editor.IDiffEditor): void {
  const container = editor.getContainerDomNode()
  const handleMouseOver = (event: MouseEvent) => {
    if (event.target instanceof Element && event.target.closest('.find-widget > .button.codicon-widget-close'))
      event.stopPropagation()
  }
  container.addEventListener('mouseover', handleMouseOver, true)
  editor.onDidDispose(() => container.removeEventListener('mouseover', handleMouseOver, true))
}
