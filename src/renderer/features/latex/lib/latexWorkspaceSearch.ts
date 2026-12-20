/**
 * @description 工作区搜索的源码快照。
 */
export interface LatexSearchSource {
  /** 工作区相对路径。 */
  fileName: string
  /** 搜索时的完整文本。 */
  text: string
}

/**
 * @description 一处匹配及其行内预览信息。
 */
export interface LatexSearchMatch {
  /** UTF-16 起止偏移，结束位置不包含在匹配中。 */
  start: number
  /** UTF-16 结束偏移。 */
  end: number
  /** 从一开始的行号。 */
  lineNumber: number
  /** 从一开始的列号。 */
  columnNumber: number
  /** 匹配前的行内文本。 */
  prefix: string
  /** 用于显示的匹配文本。 */
  preview: string
  /** 匹配后的行内文本。 */
  suffix: string
  /** 正则捕获组，不含整个匹配。 */
  captures: (string | undefined)[]
  /** 命名捕获组。 */
  namedCaptures?: Record<string, string | undefined>
}

/**
 * @description 一个文件内的搜索结果。
 */
export interface LatexSearchGroup {
  /** 对应源码的工作区相对路径。 */
  fileName: string
  /** 按偏移排序的匹配。 */
  matches: LatexSearchMatch[]
}

/**
 * @description 搜索任务参数。
 */
export interface LatexSearchRequest {
  /** 输入的查询。 */
  query: string
  /** 是否按正则表达式解释查询。 */
  regex: boolean
  /** 是否区分大小写。 */
  matchCase: boolean
  /** 本次搜索的源码快照。 */
  sources: LatexSearchSource[]
}

/**
 * @description 工作区搜索结果。
 */
export interface LatexSearchResult {
  /** 包含匹配的文件。 */
  groups: LatexSearchGroup[]
  /** 达到结果数量上限时为真。 */
  truncated: boolean
  /** 查询无效时的错误说明。 */
  error?: string
}

const MAX_MATCHES = 5000

/**
 * @description 搜索源码快照，供后台搜索任务调用。
 * @param request 查询和源码快照。
 * @returns 按文件分组的匹配及错误状态。
 */
export function searchLatexSources(request: LatexSearchRequest): LatexSearchResult {
  const { query, regex, matchCase, sources } = request
  const result: LatexSearchResult = { groups: [], truncated: false }
  if (!query)
    return result
  let pattern: RegExp
  try {
    const source = regex
      ? query
      : query.replace(/[.*+?^{}$()|[\]\\]/g, '\\$&')
    pattern = new RegExp(source, matchCase ? 'gm' : 'gim')
  }
  catch (error) {
    result.error = String((error as Error).message)
    return result
  }

  let count = 0
  for (const { fileName, text } of sources) {
    const matches: LatexSearchMatch[] = []
    let lineNumber = 1
    let lineStart = 0
    let newline = text.indexOf('\n')
    pattern.lastIndex = 0
    while (true) {
      const match = pattern.exec(text)
      if (!match)
        break
      if (count >= MAX_MATCHES) {
        result.truncated = true
        break
      }
      const start = match.index
      const end = start + match[0].length
      while (newline !== -1 && newline < start) {
        lineNumber++
        lineStart = newline + 1
        newline = text.indexOf('\n', lineStart)
      }
      const lineEnd = newline === -1
        ? text.length
        : newline
      const prefixStart = Math.max(lineStart, start - 80)
      matches.push({
        start,
        end,
        lineNumber,
        columnNumber: start - lineStart + 1,
        prefix: (prefixStart > lineStart
          ? '…'
          : '') + text.slice(prefixStart, start),
        preview: text.slice(start, Math.min(end, start + 160)).replace(/\r?\n/g, ' ↵ ')
          + (end - start > 160
            ? '…'
            : ''),
        suffix: end <= lineEnd
          ? text.slice(end, Math.min(lineEnd, end + 80)).replace(/\r$/, '') + (lineEnd - end > 80
            ? '…'
            : '')
          : '',
        captures: match.slice(1),
        namedCaptures: match.groups,
      })
      count++
      // 零长度匹配需要手动前进，避免重复匹配同一位置。
      if (end === start)
        pattern.lastIndex++
    }
    if (matches.length)
      result.groups.push({ fileName, matches })
    if (result.truncated)
      break
  }
  return result
}

/**
 * @description 展开正则替换中的捕获组及 JavaScript 替换标记。
 * @param text 匹配所在的完整文本。
 * @param match 对应的匹配。
 * @param replacement 替换输入。
 * @param regex 是否启用正则模式。
 * @returns 当前匹配的替换文本。
 */
export function expandLatexReplacement(
  text: string,
  match: LatexSearchMatch,
  replacement: string,
  regex: boolean,
): string {
  if (!regex)
    return replacement
  return replacement.replace(/\$([$&\x60']|<[^>]*>|\d{1,2})/g, (token: string, value: string) => {
    if (value === '$')
      return '$'
    if (value === '&')
      return text.slice(match.start, match.end)
    if (value === '\x60')
      return text.slice(0, match.start)
    if (value === '\'')
      return text.slice(match.end)
    if (value.startsWith('<')) {
      if (!match.namedCaptures)
        return token
      const name = value.slice(1, -1)
      return Object.hasOwn(match.namedCaptures, name)
        ? match.namedCaptures[name] ?? ''
        : ''
    }
    const index = Number(value)
    if (index > 0 && index <= match.captures.length)
      return match.captures[index - 1] ?? ''
    const first = Number(value[0])
    if (value.length === 2 && first > 0 && first <= match.captures.length)
      return (match.captures[first - 1] ?? '') + value[1]
    return token
  })
}

/**
 * @description 按原始偏移替换选中的匹配。
 * @param text 搜索时的完整文本。
 * @param matches 按偏移排序的匹配。
 * @param replacement 替换输入。
 * @param regex 是否启用正则模式。
 * @returns 替换后的完整文本。
 */
export function replaceLatexMatches(
  text: string,
  matches: LatexSearchMatch[],
  replacement: string,
  regex: boolean,
): string {
  let cursor = 0
  let next = ''
  for (const match of matches) {
    next += text.slice(cursor, match.start)
    next += expandLatexReplacement(text, match, replacement, regex)
    cursor = match.end
  }
  return next + text.slice(cursor)
}
