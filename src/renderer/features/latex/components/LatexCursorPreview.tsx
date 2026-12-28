import MathSegments from '@renderer/components/ui/MathSegments'
import { latexPreviewAt } from '@renderer/features/latex/lib/latexCursorPreview'
import { getLatexWorkspacePreviewInfo } from '@shared/lib/latexWorkspacePreview'
import { type LatexWorkspaceEntry } from '@shared/types'
import katex from 'katex'
import * as monaco from 'monaco-editor'
import { useLayoutEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import LatexWorkspaceAssetPreview from './LatexWorkspaceAssetPreview'

export interface PreviewSettings {
  latexMathPreview: boolean
  latexImagePreview: boolean
  latexTablePreview: boolean
}

export interface PreviewWorkspace {
  previewSettings: PreviewSettings
  paperId: string
  workspaceRoot: string
  files: LatexWorkspaceEntry[]
  refreshKey: number
}

function TablePreview({ body }: { body: string }) {
  const counts = new Map<string, number>()
  const keyFor = (text: string) => {
    const count = counts.get(text) ?? 0
    counts.set(text, count + 1)
    return `${text}:${count}`
  }
  const rows = body.replace(/\\(?:toprule|midrule|bottomrule|hline|addlinespace)\b(?:\[[^\]]*\])?|\\(?:cmidrule|cline)(?:\([^)]*\))?\{[^}]*\}/g, '')
    .split(/\\\\(?:\[[^\]]*\])?/)
    .map(row => row.trim())
    .filter(Boolean)
  return (
    <table className="border-collapse border-y border-current text-sm whitespace-nowrap">
      <tbody>
        {rows.map(row => (
          <tr key={keyFor(row)} className="border-b border-hairline first:font-semibold last:border-none">
            {row.split(/(?<!\\)&/).map((cell) => {
              const span = /^\\multicolumn\{(\d+)\}\{[^}]*\}\{(.*)\}$/s.exec(cell.trim())
              const value = (span?.[2] ?? cell).trim().replace(/\\([%&_#])/g, '$1').replace(/\\(?:textbf|textit|emph|underline|bestscore)\{([^{}]*)\}/g, '$1')
              return (
                <td key={keyFor(cell)} colSpan={Number(span?.[1] ?? 1)} className="px-2 py-1 text-center first:text-left">
                  <MathSegments parts={value.split(/(\$[^$]+\$)/)} />
                </td>
              )
            })}
          </tr>
        ))}
      </tbody>
    </table>
  )
}

function resolveImage(files: LatexWorkspaceEntry[], fileName: string, path: string) {
  const paths = files.filter(f => !f.directory && getLatexWorkspacePreviewInfo(f.path)).map(f => f.path)
  for (const base of [
    '',
    fileName.slice(0, fileName.lastIndexOf('/') + 1),
  ]) {
    const parts: string[] = []
    for (const part of (base + path).split('/')) {
      if (part === '..')
        parts.pop()
      else if (part && part !== '.')
        parts.push(part)
    }
    const target = parts.join('/')
    const found = paths.find(p => p === target) ?? paths.find(p => p.replace(/\.[^.]+$/, '') === target)
    if (found)
      return found
  }
}

export default function LatexCursorPreview({ previewSettings, editor, fileName, files, ...workspace }: PreviewWorkspace & {
  editor: monaco.editor.IStandaloneCodeEditor
  fileName: string
}) {
  const [node] = useState(() => document.createElement('div'))
  const [item, setItem] = useState<ReturnType<typeof latexPreviewAt>>()
  const { latexMathPreview, latexImagePreview, latexTablePreview } = previewSettings

  useLayoutEffect(() => {
    const enabled = { math: latexMathPreview, image: latexImagePreview, table: latexTablePreview }
    let anchor: monaco.IPosition | null = null
    const widget: monaco.editor.IContentWidget = {
      getId: () => 'latex.cursorPreview',
      getDomNode: () => node,
      suppressMouseDown: true,
      getPosition: () => anchor && ({
        position: anchor,
        preference: [
          monaco.editor.ContentWidgetPositionPreference.ABOVE,
          monaco.editor.ContentWidgetPositionPreference.BELOW,
        ],
      }),
    }
    editor.addContentWidget(widget)
    let frame = 0
    const hide = () => {
      cancelAnimationFrame(frame)
      frame = 0
      anchor = null
      setItem(undefined)
      editor.layoutContentWidget(widget)
    }
    const update = () => {
      frame = 0
      const model = editor.getModel()
      const position = editor.getPosition()
      if (!model || !position || !editor.hasTextFocus() || !editor.getSelection()?.isEmpty()
        || !(latexMathPreview || latexImagePreview || latexTablePreview)) {
        hide()
        return
      }
      const next = latexPreviewAt(model, position)
      if (!next || !enabled[next.kind]) {
        hide()
        return
      }
      // 同一视觉行内固定横向位置，避免输入时预览跟着每个字符移动。
      const start = model.getPositionAt(next.start)
      const column = start.lineNumber === position.lineNumber
        ? start.column
        : 1
      const left = { lineNumber: position.lineNumber, column }
      anchor = editor.getScrolledVisiblePosition(left)?.top === editor.getScrolledVisiblePosition(position)?.top
        ? left
        : position
      setItem(next)
      editor.layoutContentWidget(widget)
    }
    // 一次输入会同时改变内容和光标，等两者同步后再计算预览。
    const schedule = () => {
      if (!frame)
        frame = requestAnimationFrame(update)
    }
    const observer = new ResizeObserver(() => editor.layoutContentWidget(widget))
    observer.observe(node)
    const listeners = [
      editor.onDidChangeCursorSelection(schedule),
      editor.onDidChangeModelContent(schedule),
      editor.onDidFocusEditorText(schedule),
      editor.onDidBlurEditorText(hide),
      editor.onKeyDown((event) => {
        if (event.keyCode === monaco.KeyCode.Escape)
          hide()
      }),
    ]
    schedule()
    return () => {
      cancelAnimationFrame(frame)
      observer.disconnect()
      listeners.forEach(listener => listener.dispose())
      editor.removeContentWidget(widget)
    }
  }, [
    editor,
    node,
    latexMathPreview,
    latexImagePreview,
    latexTablePreview,
  ])

  if (!item)
    return null
  let mathHtml: string | undefined
  let mathError: string | undefined
  if (item.kind === 'math') {
    try {
      mathHtml = katex.renderToString(item.body, {
        displayMode: true,
        throwOnError: true,
        strict: false,
        trust: false,
      })
    }
    catch (error) {
      if (!(error instanceof katex.ParseError))
        throw error
      mathError = error.message
    }
  }
  const image = item.kind === 'image' && resolveImage(files, fileName, item.body)
  return createPortal(
    <div
      role="tooltip"
      className="my-1 max-h-[40vh] max-w-[min(720px,100%)] overflow-auto rounded-xl border border-hairline bg-panel p-3 font-sans text-text shadow-lg"
    >
      {mathError && (
        <div className="line-clamp-3 w-[min(520px,65vw)] text-sm leading-5 wrap-anywhere whitespace-normal text-danger-text">
          {mathError}
        </div>
      )}
      {mathHtml && (
        <span
          className="math-block"
          // KaTeX 禁用受信任命令，仅输出公式标记。
          // eslint-disable-next-line react/dom-no-dangerously-set-innerhtml
          dangerouslySetInnerHTML={{ __html: mathHtml }}
        />
      )}
      {item.kind === 'table' && <TablePreview body={item.body} />}
      {item.kind === 'image' && (image
        ? (
            <div className="h-[min(320px,38vh)] w-[min(460px,80vw)]">
              <LatexWorkspaceAssetPreview {...workspace} fileName={image} />
            </div>
          )
        : (
            <span className="text-sm text-muted">
              无法预览图片 ·
              {item.body}
            </span>
          ))}
    </div>,
    node,
  )
}
