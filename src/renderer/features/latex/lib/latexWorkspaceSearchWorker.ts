import { type LatexSearchRequest, searchLatexSources } from './latexWorkspaceSearch'

// 正则在独立任务中运行，主线程可终止耗时过长的查询。
globalThis.onmessage = ({ data }: MessageEvent<LatexSearchRequest>) => {
  globalThis.postMessage(searchLatexSources(data))
}
