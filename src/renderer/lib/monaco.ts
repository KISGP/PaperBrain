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
