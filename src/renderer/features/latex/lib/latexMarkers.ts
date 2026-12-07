import * as monaco from 'monaco-editor'
import { type LatexAnalysis, offsetToLatexPosition } from './latexAnalysis'

const MARKER_OWNER = 'latex-analysis'
// 未闭合参数会把 endOffset 拖到全文末尾，超出此长度的范围收敛为命令头。
const MAX_MARKER_SPAN = 120
const CLAMPED_MARKER_SPAN = 8

/**
 * @description 组装分析结果与索引对比出的诊断标记，并写入对应 Monaco 模型；无模型时静默跳过。
 * @param fileName 工作区内相对路径（Monaco 模型键）。
 * @param text 用于偏移转行列。
 * @param analysis 分析结果。
 * @param labelKeys 全工作区已知 label 键集合。
 * @param bibKeys 全工作区已知文献键集合。
 */
export function applyLatexAnalysisMarkers(
  fileName: string,
  text: string,
  analysis: LatexAnalysis,
  labelKeys: Set<string>,
  bibKeys: Set<string>,
): void {
  const model = monaco.editor.getModel(monaco.Uri.parse(fileName))
  if (!model)
    return
  const markers: monaco.editor.IMarkerData[] = []
  const rangeOf = (offset: number, endOffset: number): monaco.IRange => {
    let end = endOffset
    if (end - offset > MAX_MARKER_SPAN)
      end = offset + CLAMPED_MARKER_SPAN
    const start = offsetToLatexPosition(text, offset)
    const endPosition = offsetToLatexPosition(text, Math.max(offset, end - 1))
    return {
      startLineNumber: start.lineNumber,
      startColumn: start.columnNumber,
      endLineNumber: endPosition.lineNumber,
      endColumn: endPosition.columnNumber + 1,
    }
  }
  const addMarker = (
    offset: number,
    endOffset: number,
    severity: monaco.MarkerSeverity,
    message: string,
  ): void => {
    markers.push({
      severity,
      message,
      ...rangeOf(offset, endOffset),
      source: 'latex',
    })
  }

  for (const issue of analysis.envIssues) {
    const message = issue.kind === 'unclosed'
      ? `环境 «${issue.name}» 未闭合`
      : issue.kind === 'mismatch'
        ? `此处 \\end{${issue.name}} 与环境 «${issue.contextName ?? issue.name}» 不匹配`
        : `多余的 \\end{${issue.name}}`
    addMarker(issue.offset, issue.endOffset, monaco.MarkerSeverity.Error, message)
  }
  for (const issue of analysis.mathIssues) {
    addMarker(issue.offset, issue.endOffset, monaco.MarkerSeverity.Error, issue.message)
  }
  for (const usage of analysis.refUsages) {
    const missing = usage.keys.filter(key => !labelKeys.has(key))
    if (missing.length > 0)
      addMarker(usage.offset, usage.endOffset, monaco.MarkerSeverity.Warning, `引用的标签不存在：${missing.join('、')}`)
  }
  for (const usage of analysis.citeUsages) {
    const missing = usage.keys.filter(key => !bibKeys.has(key))
    if (missing.length > 0)
      addMarker(usage.offset, usage.endOffset, monaco.MarkerSeverity.Warning, `文献键不在 .bib 文件中：${missing.join('、')}`)
  }
  monaco.editor.setModelMarkers(model, MARKER_OWNER, markers)
}

/**
 * @description 清除文件的诊断标记（文件关闭/删除时调用）。
 */
export function clearLatexAnalysisMarkers(fileName: string): void {
  const model = monaco.editor.getModel(monaco.Uri.parse(fileName))
  if (!model)
    return
  monaco.editor.setModelMarkers(model, MARKER_OWNER, [])
}
