/**
 * @description 编辑期间在后台解析文档，主线程按版本应用结果。
 */

import { analyzeLatex } from './latexAnalysis'

globalThis.onmessage = ({ data }: MessageEvent<{ fileName: string, version: number, text: string }>) => {
  const { fileName, version, text } = data
  const errors: string[] = []
  const analysis = analyzeLatex(text, message => errors.push(message))
  globalThis.postMessage({ fileName, version, analysis, errors })
}
