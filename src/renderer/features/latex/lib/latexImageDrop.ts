import { type LatexImportEntry, type LatexWorkspaceEntry } from '@shared/types'
import * as monaco from 'monaco-editor'
import toast from 'react-hot-toast'

export const INTERNAL_DND_TYPE = 'application/x-paperbrain-latex-entry'
export type ImportImages = (entries: LatexImportEntry[]) => Promise<string[]>

const imagePattern = /\.(?:png|jpe?g|pdf)$/i

function prepareImages(transfer: DataTransfer, files: LatexWorkspaceEntry[], paperId: string, workspaceRoot: string, importImages: ImportImages) {
  const internal = transfer.getData(INTERNAL_DND_TYPE)
  if (internal) {
    const data = JSON.parse(internal) as { paperId?: unknown, workspaceRoot?: unknown, paths?: unknown } | null
    if (data?.paperId !== paperId || data.workspaceRoot !== workspaceRoot || !Array.isArray(data.paths))
      throw new Error('请从当前工作区拖入图片')
    const paths = data.paths as unknown[]
    return paths.filter((path): path is string => typeof path === 'string'
      && imagePattern.test(path) && !/[\\{}%#$&^~\r\n]/.test(path)
      && files.some(file => !file.directory && file.path === path))
  }

  const taken = new Set(files.map(file => file.path.toLowerCase()))
  const entries: LatexImportEntry[] = []
  for (const file of Array.from(transfer.files)) {
    if (!imagePattern.test(file.name))
      continue
    const sourcePath = window.api.pathForFile(file)
    if (!sourcePath)
      throw new Error('请从资源管理器拖入本地图片')
    const dot = file.name.lastIndexOf('.')
    const stem = file.name.slice(0, dot).replace(/[^\p{L}\p{N}_-]+/gu, '-') || 'image'
    const ext = file.name.slice(dot).toLowerCase()
    let relativePath = `figures/${stem}${ext}`
    for (let n = 2; taken.has(relativePath.toLowerCase()); n++)
      relativePath = `figures/${stem}-${n}${ext}`
    taken.add(relativePath.toLowerCase())
    // 同批图片共享顶层目录，避免导入服务对目录本身重命名。
    entries.push({
      rootIndex: 0,
      kind: 'file',
      relativePath,
      sourcePath,
    })
  }
  return entries.length
    ? importImages(entries)
    : []
}

function figureSource(paths: string[], source: string) {
  const labels = new Set(Array.from(source.matchAll(/\\label\s*\{([^}]+)\}/g), match => match[1]))
  return paths.map((path) => {
    const base = `fig:${path.slice(path.lastIndexOf('/') + 1, path.lastIndexOf('.')).replace(/[^\p{L}\p{N}_-]+/gu, '-')}`
    let label = base
    for (let n = 2; labels.has(label); n++)
      label = `${base}-${n}`
    labels.add(label)
    return [
      '\\begin{figure}[htbp]',
      '  \\centering',
      `  \\includegraphics[width=\\linewidth]{${path}}`,
      '  \\caption{}',
      `  \\label{${label}}`,
      '\\end{figure}',
    ].join('\n')
  }).join('\n\n')
}

/**
 * @description 接管图片拖放，保留 Monaco 原生文本拖动，并将整批插图作为一次可撤销编辑。
 */
export function registerImageDrop(editor: monaco.editor.IStandaloneCodeEditor, files: LatexWorkspaceEntry[], paperId: string, workspaceRoot: string, importImages: ImportImages) {
  const node = editor.getDomNode()
  if (!node)
    return
  const insert = async (transfer: DataTransfer, position: monaco.IPosition) => {
    const model = editor.getModel()
    if (!model)
      return
    const mark = editor.createDecorationsCollection([
      {
        range: monaco.Range.fromPositions(position),
        options: { stickiness: monaco.editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges },
      },
    ])
    try {
      const result = prepareImages(transfer, files, paperId, workspaceRoot, importImages)
      if (Array.isArray(result) && !result.length)
        throw new Error('请拖入 PNG、JPEG 或 PDF 图片，文件路径需适用于 LaTeX')
      const paths = await result
      if (!paths.length)
        return
      if (model.isDisposed() || editor.getModel() !== model || !mark.getRange(0)) {
        toast.error('编辑文件已切换，未插入图片引用')
        return
      }
      const line = mark.getRange(0)!.startLineNumber
      const content = model.getLineContent(line)
      const beforeEnd = /^\s*\\end\{document\}/.test(content)
      const append = !beforeEnd && !!content.trim()
      const start = append
        ? content.length + 1
        : 1
      const range = new monaco.Range(line, start, line, beforeEnd
        ? 1
        : content.length + 1)
      const figures = figureSource(paths, model.getValue())
      const text = append
        ? `\n${figures}`
        : `${figures}\n`
      editor.pushUndoStop()
      if (!editor.executeEdits('latex.dropFigure', [
        { range, text },
      ])) {
        throw new Error('无法插入图片引用')
      }
      editor.pushUndoStop()
      const caption = { lineNumber: line + (append ? 4 : 3), column: 12 }
      editor.setPosition(caption)
      editor.revealPositionInCenterIfOutsideViewport(caption)
      editor.focus()
    }
    catch (error) {
      toast.error(error instanceof Error
        ? error.message
        : '图片插入失败')
    }
    finally {
      if (!model.isDisposed() && editor.getModel() === model)
        mark.clear()
    }
  }
  const handle = (event: DragEvent) => {
    const transfer = event.dataTransfer
    if (!transfer || !transfer.types.some(type => type === 'Files' || type === INTERNAL_DND_TYPE))
      return
    event.preventDefault()
    event.stopPropagation()
    transfer.dropEffect = 'copy'
    if (event.type === 'drop') {
      const position = editor.getTargetAtClientPoint(event.clientX, event.clientY)?.position ?? editor.getPosition()
      if (position)
        void insert(transfer, position)
    }
  }
  node.addEventListener('dragover', handle, true)
  node.addEventListener('drop', handle, true)
  return () => {
    node.removeEventListener('dragover', handle, true)
    node.removeEventListener('drop', handle, true)
  }
}
