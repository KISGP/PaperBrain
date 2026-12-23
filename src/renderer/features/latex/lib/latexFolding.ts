interface FoldingRange {
  start: number
  end: number
}

interface Section {
  level: number
  line: number
  environmentDepth: number
}

interface Environment {
  name: string
  line: number
}

const SECTION_LEVELS: Record<string, number> = {
  part: 0,
  chapter: 1,
  section: 2,
  subsection: 3,
  subsubsection: 4,
  paragraph: 5,
  subparagraph: 6,
}

const VERBATIM_ENVIRONMENTS = new Set([
  'comment',
  'verbatim',
  'verbatim*',
  'Verbatim',
  'lstlisting',
  'minted',
])

const DEFINITION_GROUPS: Record<string, number> = {
  newcommand: 1,
  renewcommand: 1,
  providecommand: 1,
  DeclareRobustCommand: 1,
  newenvironment: 2,
  renewenvironment: 2,
  NewDocumentCommand: 2,
  RenewDocumentCommand: 2,
  ProvideDocumentCommand: 2,
  DeclareDocumentCommand: 2,
  NewDocumentEnvironment: 3,
  RenewDocumentEnvironment: 3,
  ProvideDocumentEnvironment: 3,
  DeclareDocumentEnvironment: 3,
}

function skipTrivia(text: string, start: number): number {
  let index = start
  while (index < text.length) {
    if (/\s/.test(text[index])) {
      index++
    }
    else if (text[index] === '%') {
      const newline = text.indexOf('\n', index)
      index = newline < 0
        ? text.length
        : newline + 1
    }
    else {
      break
    }
  }
  return index
}

function groupEnd(text: string, start: number): number | null {
  const closing = [
    text[start] === '{'
      ? '}'
      : ']',
  ]
  for (let index = start + 1; index < text.length; index++) {
    const char = text[index]
    if (char === '\\') {
      index++
    }
    else if (char === '%') {
      const newline = text.indexOf('\n', index)
      if (newline < 0)
        return null
      index = newline
    }
    else if (char === '{' || (char === '[' && closing.at(-1) === ']')) {
      closing.push(char === '{'
        ? '}'
        : ']')
    }
    else if (char === closing.at(-1)) {
      closing.pop()
      if (closing.length === 0)
        return index + 1
    }
  }
  return null
}

function sectionEnd(text: string, start: number): number | null {
  let index = skipTrivia(text, start)
  if (text[index] === '*')
    index = skipTrivia(text, index + 1)
  if (text[index] === '[') {
    const end = groupEnd(text, index)
    if (end === null)
      return null
    index = skipTrivia(text, end)
  }
  return text[index] === '{'
    ? groupEnd(text, index)
    : null
}

function definitionEnd(text: string, start: number, groupCount: number): number | null {
  let index = skipTrivia(text, start)
  if (text[index] === '*')
    index = skipTrivia(text, index + 1)
  if (text[index] === '{') {
    const end = groupEnd(text, index)
    if (end === null)
      return null
    index = end
  }
  else if (text[index] === '\\' && /[a-z@]/i.test(text[index + 1] ?? '')) {
    index += 2
    while (index < text.length && /[a-z@]/i.test(text[index]))
      index++
  }
  else {
    return null
  }
  index = skipTrivia(text, index)
  while (text[index] === '[') {
    const end = groupEnd(text, index)
    if (end === null)
      return null
    index = skipTrivia(text, end)
  }
  for (let group = 0; group < groupCount; group++) {
    if (text[index] !== '{')
      return null
    const end = groupEnd(text, index)
    if (end === null)
      return null
    index = group + 1 < groupCount
      ? skipTrivia(text, end)
      : end
  }
  return index
}

function environmentArgument(text: string, start: number): { name: string, end: number } | null {
  const index = skipTrivia(text, start)
  if (text[index] !== '{')
    return null
  let end = index + 1
  while (end < text.length && !/[{}\s\\%]/.test(text[end]))
    end++
  if (end === index + 1 || text[end] !== '}')
    return null
  const name = text.slice(index + 1, end)
  return { name, end: end + 1 }
}

function verbatimEnd(text: string, start: number, name: string): { start: number, end: number } | null {
  let newline = text.indexOf('\n', start)
  while (newline >= 0) {
    const lineStart = newline + 1
    newline = text.indexOf('\n', lineStart)
    const line = text.slice(lineStart, newline < 0
      ? text.length
      : newline)
    const match = /^[\t ]*\\end[\t ]*\{([^{}\s]+)\}/.exec(line)
    if (match?.[1] === name) {
      return {
        start: lineStart + match[0].indexOf('\\'),
        end: lineStart + match[0].length,
      }
    }
  }
  return null
}

function normalizeRanges(ranges: FoldingRange[]): FoldingRange[] {
  ranges.sort((a, b) => a.start - b.start || b.end - a.end)
  const result: FoldingRange[] = []
  const parents: FoldingRange[] = []
  for (const range of ranges) {
    if (range.end <= range.start)
      continue
    while (parents.length && range.start > parents[parents.length - 1].end)
      parents.pop()
    const parent = parents.at(-1)
    // Monaco 只支持嵌套或互不相交的范围，同一行也只能有一个折叠入口。
    if (parent && (range.start === parent.start || range.end > parent.end))
      continue
    result.push(range)
    parents.push(range)
  }
  return result
}

/**
 * @description 从 LaTeX 源码计算章节和配对环境的折叠行范围。
 * @param text 当前文本模型的全文。
 * @returns 使用一基行号的嵌套折叠范围。
 */
export function getLatexFoldingRanges(text: string): FoldingRange[] {
  const lineStarts = [0]
  for (let newline = text.indexOf('\n'); newline >= 0; newline = text.indexOf('\n', newline + 1))
    lineStarts.push(newline + 1)

  const lineAt = (offset: number): number => {
    let low = 0
    let high = lineStarts.length
    while (low + 1 < high) {
      const middle = (low + high) >>> 1
      if (lineStarts[middle] <= offset)
        low = middle
      else
        high = middle
    }
    return low + 1
  }

  const ranges: FoldingRange[] = []
  const sections: Section[] = []
  const environments: Environment[] = []
  const closeSections = (depth: number, end: number): void => {
    while (sections.length && sections[sections.length - 1].environmentDepth >= depth) {
      const section = sections.pop()!
      ranges.push({ start: section.line, end })
    }
  }
  const closeEnvironment = (name: string, line: number): void => {
    const current = environments.at(-1)
    if (!current || current.name !== name) {
      if (name === 'document')
        closeSections(0, line - 1)
      else
        closeSections(1, line - 1)
      // 错配后无法可靠判断外层边界，丢弃尚未配对的环境。
      environments.length = 0
      return
    }
    closeSections(environments.length, line - 1)
    environments.pop()
    ranges.push({ start: current.line, end: line })
  }

  let index = 0
  while (index < text.length) {
    if (text[index] === '%') {
      const newline = text.indexOf('\n', index)
      index = newline < 0
        ? text.length
        : newline + 1
      continue
    }
    if (text[index] !== '\\') {
      index++
      continue
    }

    const start = index++
    while (index < text.length && /[a-z@]/i.test(text[index]))
      index++
    if (index === start + 1) {
      // 转义的百分号和反斜杠不会开启注释或命令。
      index++
      continue
    }
    const command = text.slice(start + 1, index)
    if (Object.hasOwn(DEFINITION_GROUPS, command)) {
      // 定义体中的章节和环境命令尚未执行，不能作为当前文档的折叠边界。
      const end = definitionEnd(text, index, DEFINITION_GROUPS[command])
      if (end !== null)
        index = end
      continue
    }
    if (command === 'verb') {
      const delimiterAt = text[index] === '*'
        ? index + 1
        : index
      const delimiter = text[delimiterAt]
      if (delimiter && !/\s/.test(delimiter)) {
        const newline = text.indexOf('\n', delimiterAt + 1)
        const body = text.slice(delimiterAt + 1, newline < 0
          ? text.length
          : newline)
        const end = body.indexOf(delimiter)
        if (end >= 0) {
          index = delimiterAt + end + 2
        }
        else {
          index = newline < 0
            ? text.length
            : newline
        }
      }
      continue
    }

    if (Object.hasOwn(SECTION_LEVELS, command)) {
      const end = sectionEnd(text, index)
      if (end === null)
        continue
      const level = SECTION_LEVELS[command]
      const line = lineAt(start)
      const depth = environments.length
      while (sections.length && sections[sections.length - 1].environmentDepth === depth && sections[sections.length - 1].level >= level) {
        const previous = sections.pop()!
        ranges.push({ start: previous.line, end: line - 1 })
      }
      sections.push({ level, line, environmentDepth: depth })
      index = end
      continue
    }

    if (command !== 'begin' && command !== 'end')
      continue
    const argument = environmentArgument(text, index)
    if (!argument)
      continue
    index = argument.end
    const line = lineAt(start)
    if (command === 'end') {
      closeEnvironment(argument.name, line)
      continue
    }
    environments.push({ name: argument.name, line })
    if (VERBATIM_ENVIRONMENTS.has(argument.name)) {
      const end = verbatimEnd(text, index, argument.name)
      if (!end)
        break
      closeEnvironment(argument.name, lineAt(end.start))
      index = end.end
    }
  }
  closeSections(0, lineStarts.length)
  return normalizeRanges(ranges)
}
