import { latexParser } from 'latex-utensils'

/**
 * @description 文本偏移对应的行列位置（一基行列，与 Monaco 列号同为 UTF-16 码元计数）。
 */
export interface LatexPosition {
  lineNumber: number
  columnNumber: number
}

/**
 * @description 大纲条目；非章节条目挂在其所属最近章节下形成树。
 */
export interface OutlineEntry {
  // 条目类别。
  kind: 'section' | 'label' | 'float' | 'math'
  // 展示标题；浮动体缺 caption 时回落环境名。
  title: string
  // 章节原始层级（part/chapter=0、section=1、subsection=2、subsubsection=3），非章节为 -1。
  sectionLevel: number
  // 在树中的深度，用于 UI 缩进。
  depth: number
  // 在文本中的起始偏移。
  offset: number
  // 起始行列位置。
  position: LatexPosition
  // 子条目。
  children: OutlineEntry[]
  // 浮动体环境名（仅 kind=float 时存在，用于图标区分 figure/table）。
  env?: string
}

/**
 * @description 文件内的 \label 条目。
 */
export interface LatexLabelEntry {
  name: string
  offset: number
}

/**
 * @description \ref 系命令的一次使用；offset/endOffset 覆盖整条命令。
 */
export interface LatexRefUsage {
  // 逗号拆分后的引用键。
  keys: string[]
  offset: number
  endOffset: number
}

/**
 * @description \cite 系命令的一次使用；offset/endOffset 覆盖整条命令。
 */
export interface LatexCiteUsage {
  keys: string[]
  offset: number
  endOffset: number
}

/**
 * @description 环境配对问题。
 */
export interface LatexEnvIssue {
  // 问题类型：unclosed=有 begin 无 end、stray=多余 end、mismatch=end 与当前开放环境错配。
  kind: 'unclosed' | 'stray' | 'mismatch'
  // 涉及的环境名。
  name: string
  // 错配时记录当时的开放环境名。
  contextName?: string
  // 问题定位偏移（unclosed 取 begin、其余取 end）。
  offset: number
  // 定位范围的结束偏移。
  endOffset: number
}

/**
 * @description 数学定界符问题。
 */
export interface LatexMathIssue {
  offset: number
  endOffset: number
  // 人话消息，直接进波浪线悬停。
  message: string
}

/**
 * @description 单文件 LaTeX 文本的一次完整分析结果。
 */
export interface LatexAnalysis {
  // utensils 解析是否成功；false 时条目来自降级扫描器。
  ok: boolean
  // 扁平章节条目（构建大纲树前）。
  sections: { level: number, title: string, offset: number }[]
  labels: LatexLabelEntry[]
  // 浮动体 figure/table 条目。
  floats: { env: string, title: string, offset: number }[]
  // 公式环境条目。
  mathEnvs: { name: string, offset: number }[]
  envIssues: LatexEnvIssue[]
  mathIssues: LatexMathIssue[]
  refUsages: LatexRefUsage[]
  citeUsages: LatexCiteUsage[]
}

// 章节命令到层级；带星变体按去星名查层级。
const SECTION_LEVELS: Record<string, number> = {
  part: 0,
  chapter: 0,
  section: 1,
  subsection: 2,
  subsubsection: 3,
}
const FLOAT_ENV_NAMES = new Set(['figure', 'figure*', 'table', 'table*'])
const MATH_ENV_NAMES = new Set([
  'equation',
  'equation*',
  'align',
  'align*',
  'alignat',
  'alignat*',
  'flalign',
  'flalign*',
  'gather',
  'gather*',
  'multline',
  'multline*',
  'eqnarray',
  'eqnarray*',
  'math',
  'displaymath',
])
// 命中这些命令名的 command.label 节点按引用使用收集。
const REF_FAMILY = new Set([
  'ref',
  'eqref',
  'cref',
  'Cref',
  'autoref',
  'pageref',
  'vref',
  'Vref',
  'nameref',
])
// cite 系命令（AST 中为普通 command 节点，键在最后一个花括号参数）。
const CITE_FAMILY = new Set([
  'cite',
  'citep',
  'citet',
  'citealp',
  'citeauthor',
  'citeyear',
  'citeyearpar',
  'footcite',
  'footfullcite',
  'textcite',
  'parencite',
  'autocite',
  'nocite',
  'Citep',
  'Citet',
  'Citeauthor',
  'Textcite',
  'Parencite',
])
// 降级扫描器用正则；cite 系允许可选参数序列。
const SECTION_RE = /\\(part|chapter|section|subsection|subsubsection)\*?(?=[\s{]|$)/g
const LABEL_RE = /\\label\s*\{/g
const FLOAT_ENV_RE = /\\begin\s*\{((?:figure|table)\*?)\}/g
const MATH_ENV_RE = /\\begin\s*\{([^{}]+)\}/g
const REF_FAMILY_RE = /\\(?:ref|eqref|cref|Cref|autoref|pageref|vref|Vref|nameref)\s*\{/g
const CITE_FAMILY_RE = /\\(?:cite|citep|citet|citealp|citeauthor|citeyear|citeyearpar|footcite|footfullcite|textcite|parencite|autocite|nocite|Citep|Citet|Citeauthor|Textcite|Parencite)\*?\s*(?:(?:\[[^\]]*\])+\s*)?\{/g
const ENV_EVENT_RE = /\\(begin|end)\s*\{([^{}]*)\}/g
const VERBATIM_ENV_NAMES = [
  'verbatim',
  'verbatim*',
  'lstlisting',
  'minted',
]
// 解析超时毫秒数；超时按解析失败走降级扫描。
const PARSE_TIMEOUT_MS = 500

/**
 * @description 判断偏移处字符是否被反斜杠转义（按紧邻前置反斜杠数量的奇偶性）。
 * @param text 全文。
 * @param index 待判定字符偏移。
 * @returns 奇数个前置反斜杠时为 true。
 */
function isEscaped(text: string, index: number): boolean {
  let backslashes = 0
  let i = index - 1
  while (i >= 0 && text[i] === '\\') {
    backslashes++
    i--
  }
  return backslashes % 2 === 1
}

/**
 * @description 把 AST 参数节点（arg.group/arg.optional）摊平为文本；空格节点以单空格并入。
 */
function flatArgText(arg: unknown): string {
  const node = arg as { kind?: string, content?: unknown }
  if (!node)
    return ''
  if (typeof node.content === 'string')
    return node.content
  if (Array.isArray(node.content))
    return node.content.map(child => flatArgText(child)).join('')
  return node.kind === 'space'
    ? ' '
    : ''
}

/**
 * @description 拆分引用键串（逗号分隔，去空白，剔空项）。
 */
function splitKeys(raw: string): string[] {
  return raw.split(',').map(key => key.trim()).filter(Boolean)
}

/**
 * @description 偏移转行列位置；行号按换行符计数，列号为该行内 UTF-16 码元数加一。
 */
export function offsetToLatexPosition(text: string, offset: number): LatexPosition {
  const clamped = Math.min(Math.max(offset, 0), text.length)
  let line = 1
  let lineStart = 0
  for (let i = 0; i < clamped; i++) {
    if (text[i] === '\n') {
      line++
      lineStart = i + 1
    }
  }
  return { lineNumber: line, columnNumber: clamped - lineStart + 1 }
}

function emptyAnalysis(): LatexAnalysis {
  return {
    ok: false,
    sections: [],
    labels: [],
    floats: [],
    mathEnvs: [],
    envIssues: [],
    mathIssues: [],
    refUsages: [],
    citeUsages: [],
  }
}

/**
 * @description 解析成功路径：从 utensils AST 提取结构与配对诊断。
 *
 * 配对失败的 begin/end 会被语法器降级为 command(begin)/command(end) 节点，正是配对诊断的信号来源。
 */
function analysisFromAst(text: string): LatexAnalysis {
  const ast = latexParser.parse(text, { enableComment: true, timeout: PARSE_TIMEOUT_MS })
  const result = emptyAnalysis()
  result.ok = true
  const walk = (nodes: readonly unknown[], envName: string | null): void => {
    for (const raw of nodes) {
      const node = raw as {
        kind: string
        name?: string
        label?: string
        args?: unknown[]
        content?: unknown
        location?: { start: { offset: number }, end: { offset: number } }
      }
      if (!node?.kind)
        continue
      const offset = node.location?.start.offset ?? -1
      const endOffset = node.location?.end.offset ?? offset
      // 注释、verb、verbatim 区域不参与任何收集。
      if (node.kind === 'comment' || node.kind === 'verb' || node.kind === 'env.verbatim')
        continue
      if (node.kind === 'command.label') {
        const name = node.name ?? ''
        if (name === 'label') {
          if (node.label)
            result.labels.push({ name: node.label, offset })
        }
        else if (REF_FAMILY.has(name) && node.label) {
          result.refUsages.push({
            keys: splitKeys(node.label),
            offset,
            endOffset,
          })
        }
        continue
      }
      if (node.kind === 'command') {
        const name = node.name ?? ''
        const baseName = name.replace(/\*$/, '')
        if (baseName in SECTION_LEVELS) {
          const args = node.args ?? []
          const titleArg = [...args].reverse().find(arg => (arg as { kind?: string })?.kind === 'arg.group')
          result.sections.push({
            level: SECTION_LEVELS[baseName],
            title: titleArg
              ? flatArgText(titleArg).trim()
              : '',
            offset,
          })
          continue
        }
        if (CITE_FAMILY.has(name)) {
          const args = node.args ?? []
          const last = args[args.length - 1]
          if (last) {
            result.citeUsages.push({
              keys: splitKeys(flatArgText(last)),
              offset,
              endOffset,
            })
          }
          continue
        }
        if (name === 'begin') {
          const args = node.args ?? []
          result.envIssues.push({
            kind: 'unclosed',
            name: flatArgText(args[0]).trim(),
            offset,
            endOffset,
          })
          continue
        }
        if (name === 'end') {
          const args = node.args ?? []
          result.envIssues.push({
            kind: envName ? 'mismatch' : 'stray',
            name: flatArgText(args[0]).trim(),
            contextName: envName ?? undefined,
            offset,
            endOffset,
          })
        }
        continue
      }
      if (node.kind === 'env' || node.kind.startsWith('env.math')) {
        const name = node.name ?? ''
        if (FLOAT_ENV_NAMES.has(name)) {
          result.floats.push({ env: name, title: findCaption(Array.isArray(node.content)
            ? node.content
            : []) ?? name, offset })
        }
        else if (MATH_ENV_NAMES.has(name) || node.kind.startsWith('env.math')) {
          result.mathEnvs.push({ name, offset })
        }
        if (node.kind === 'env') {
          walk(Array.isArray(node.content)
            ? node.content
            : [], name)
        }
        continue
      }
      if (Array.isArray(node.content))
        walk(node.content, envName)
    }
  }
  walk(ast.content, null)
  return result
}

/**
 * @description 在浮动体子树内找第一个 caption 命令的正文参数文本。
 */
function findCaption(nodes: unknown[]): string | undefined {
  for (const raw of nodes) {
    const node = raw as { kind?: string, name?: string, args?: unknown[], content?: unknown }
    if (!node?.kind)
      continue
    if (node.kind === 'command' && node.name === 'caption') {
      const args = node.args ?? []
      const textArg = [...args].reverse().find(arg => (arg as { kind?: string })?.kind === 'arg.group')
      return textArg
        ? (flatArgText(textArg).trim() || undefined)
        : undefined
    }
    if (Array.isArray(node.content)) {
      const found = findCaption(node.content)
      if (found !== undefined)
        return found
    }
  }
  return undefined
}

/**
 * @description 计算注释、verb、verbatim 等排除区（这些区域内不识别任何语法）。
 */
function scanExcludedRegions(text: string): { start: number, end: number }[] {
  const regions: { start: number, end: number }[] = []
  let i = 0
  while (i < text.length) {
    const ch = text[i]
    if (ch === '%' && !isEscaped(text, i)) {
      const end = text.indexOf('\n', i)
      regions.push({
        start: i,
        end: end === -1
          ? text.length
          : end,
      })
      i = end === -1
        ? text.length
        : end + 1
      continue
    }
    if (ch === '\\') {
      const verbMatch = /^\\verb\*?(?![a-zA-Z*])/.exec(text.slice(i, i + 8))
      if (verbMatch) {
        const delimiter = text[i + verbMatch[0].length]
        if (delimiter !== undefined && delimiter !== '\n') {
          const closeIndex = text.indexOf(delimiter, i + verbMatch[0].length + 1)
          const end = closeIndex === -1
            ? text.length
            : closeIndex + 1
          regions.push({ start: i, end })
          i = end
          continue
        }
      }
      const beginMatch = /^\\begin\s*\{([^{}]+)\}/.exec(text.slice(i, i + 64))
      if (beginMatch && VERBATIM_ENV_NAMES.includes(beginMatch[1])) {
        const endRe = new RegExp(`\\\\end\\s*\\{${beginMatch[1].replace('*', '\\*')}\\}`)
        const endMatch = endRe.exec(text.slice(i + beginMatch[0].length))
        const end = endMatch
          ? i + beginMatch[0].length + endMatch.index + endMatch[0].length
          : text.length
        regions.push({ start: i, end })
        i = end
        continue
      }
      i += 2
      continue
    }
    i++
  }
  return regions
}

/**
 * @description 生成排除区的只读判定游标（区间按 start 升序，游标只前进）。
 */
function createRegionCursor(regions: { start: number, end: number }[]): {
  isExcluded: (offset: number) => boolean
} {
  let index = 0
  return {
    isExcluded(offset: number): boolean {
      while (index < regions.length && regions[index].end <= offset)
        index++
      return index < regions.length && regions[index].start <= offset
    },
  }
}

/**
 * @description 线性扫描数学定界符配对；返回未闭合/多余定界符问题。
 */
function scanMathIssues(text: string, cursor: { isExcluded: (offset: number) => boolean }): LatexMathIssue[] {
  const issues: LatexMathIssue[] = []
  let dollar: { kind: 'inline' | 'display', offset: number } | null = null
  let bracket: { offset: number, closer: string, kind: 'inline' | 'display' } | null = null
  let i = 0
  while (i < text.length) {
    if (cursor.isExcluded(i)) {
      i++
      continue
    }
    const ch = text[i]
    if (ch === '\\') {
      const next = text[i + 1]
      if (!dollar && !bracket) {
        if (next === '[') {
          bracket = { offset: i, closer: '\\]', kind: 'display' }
          i += 2
          continue
        }
        if (next === '(') {
          bracket = { offset: i, closer: '\\)', kind: 'inline' }
          i += 2
          continue
        }
        if (next === ']' || next === ')') {
          issues.push({ offset: i, endOffset: i + 2, message: `多余的 \\${next}` })
          i += 2
          continue
        }
      }
      else if (bracket && next === bracket.closer[1]) {
        bracket = null
        i += 2
        continue
      }
      // 其余转义对（含 \$、\\）整对跳过。
      i += 2
      continue
    }
    if (ch === '$' && !isEscaped(text, i)) {
      if (!dollar) {
        if (text[i + 1] === '$') {
          dollar = { kind: 'display', offset: i }
          i += 2
        }
        else {
          dollar = { kind: 'inline', offset: i }
          i++
        }
      }
      else if (dollar.kind === 'inline') {
        dollar = null
        i++
      }
      else if (text[i + 1] === '$') {
        dollar = null
        i += 2
      }
      else {
        // display 内单 $ 按字面处理。
        i++
      }
      continue
    }
    i++
  }
  if (bracket) {
    issues.push({ offset: bracket.offset, endOffset: bracket.offset + 2, message: `定界符 ${bracket.kind === 'display'
      ? '\\[…\\]'
      : '\\(…\\)'} 未闭合` })
  }
  if (dollar) {
    issues.push({
      offset: dollar.offset,
      endOffset: dollar.offset + (dollar.kind === 'display'
        ? 2
        : 1),
      message: dollar.kind === 'display'
        ? '$$…$$ 未闭合'
        : '$…$ 未闭合',
    })
  }
  return issues
}

/**
 * @description 从指定偏移捕获一个花括号参数（支持嵌套与转义），遇排除区截断；未闭合时取已累计内容。
 */
function captureBraceArg(
  text: string,
  start: number,
  cursor: { isExcluded: (offset: number) => boolean },
): { text: string, end: number } | null {
  let i = start
  while (i < text.length && /\s/.test(text[i]))
    i++
  if (text[i] !== '{')
    return null
  let depth = 0
  let content = ''
  let end = -1
  i++
  while (i < text.length) {
    if (cursor.isExcluded(i))
      break
    const ch = text[i]
    if (ch === '\\') {
      content += text.slice(i, i + 2)
      i += 2
      continue
    }
    if (ch === '{') {
      depth++
      i++
      continue
    }
    if (ch === '}') {
      if (depth === 0) {
        end = i
        break
      }
      depth--
      i++
      continue
    }
    content += ch
    i++
  }
  if (end === -1)
    return { text: content, end: text.length }
  return { text: content, end: end + 1 }
}

/**
 * @description 解析失败路径的降级扫描：正则提取结构与引用事件，线性扫描配对问题。
 */
function analysisFromScan(text: string): LatexAnalysis {
  const result = emptyAnalysis()
  const regions = scanExcludedRegions(text)
  const cursor = createRegionCursor(regions)
  result.mathIssues.push(...scanMathIssues(text, cursor))

  // 环境事件 + 配对栈。
  const stack: { name: string, offset: number, endOffset: number }[] = []
  let match: RegExpExecArray | null
  for (;;) {
    match = ENV_EVENT_RE.exec(text)
    if (!match)
      break
    if (cursor.isExcluded(match.index))
      continue
    const event = {
      kind: match[1] as 'begin' | 'end',
      name: match[2].trim(),
      offset: match.index,
      endOffset: match.index + match[0].length,
    }
    if (event.kind === 'begin') {
      stack.push(event)
      continue
    }
    const top = stack.pop()
    if (!top) {
      result.envIssues.push({
        kind: 'stray',
        name: event.name,
        offset: event.offset,
        endOffset: event.endOffset,
      })
    }
    else if (top.name !== event.name) {
      result.envIssues.push({
        kind: 'mismatch',
        name: event.name,
        contextName: top.name,
        offset: event.offset,
        endOffset: event.endOffset,
      })
    }
  }
  for (const open of stack) {
    result.envIssues.push({
      kind: 'unclosed',
      name: open.name,
      offset: open.offset,
      endOffset: open.endOffset,
    })
  }
  ENV_EVENT_RE.lastIndex = 0

  const runRegex = (re: RegExp, handle: (m: RegExpExecArray) => void): void => {
    for (;;) {
      match = re.exec(text)
      if (!match)
        break
      if (cursor.isExcluded(match.index))
        continue
      handle(match)
    }
    re.lastIndex = 0
  }

  runRegex(SECTION_RE, (m) => {
    const baseName = m[1]
    let after = m.index + m[0].length
    const optionalSkip = /^\s*\[[^\]]*\]/.exec(text.slice(after))
    if (optionalSkip)
      after += optionalSkip[0].length
    const captured = captureBraceArg(text, after, cursor)
    result.sections.push({
      level: SECTION_LEVELS[baseName],
      title: (captured?.text ?? '').trim(),
      offset: m.index,
    })
  })
  runRegex(LABEL_RE, (m) => {
    // 正则匹配串含 {，捕获从 { 的位置开始。
    const captured = captureBraceArg(text, m.index + m[0].length - 1, cursor)
    const name = (captured?.text ?? '').trim()
    if (name)
      result.labels.push({ name, offset: m.index })
  })
  runRegex(FLOAT_ENV_RE, (m) => {
    const envName = m[1]
    const restBegin = m.index + m[0].length
    const endRe = new RegExp(`\\\\end\\s*\\{${envName.replace('*', '\\*')}\\}`)
    const endMatch = endRe.exec(text.slice(restBegin))
    const spanEnd = endMatch
      ? restBegin + endMatch.index
      : Math.min(text.length, restBegin + 4000)
    const captionRe = /\\caption\s*(?:\[[^\]]*\]\s*)?\{/g
    let title: string | null = null
    for (;;) {
      const captionMatch = captionRe.exec(text.slice(restBegin, spanEnd))
      if (!captionMatch)
        break
      const absolute = restBegin + captionMatch.index
      if (cursor.isExcluded(absolute))
        continue
      const captured = captureBraceArg(text, absolute + captionMatch[0].length, cursor)
      title = (captured?.text ?? '').trim() || envName
      break
    }
    result.floats.push({ env: envName, title: title ?? envName, offset: m.index })
  })
  runRegex(MATH_ENV_RE, (m) => {
    const envName = m[1].trim()
    if (MATH_ENV_NAMES.has(envName))
      result.mathEnvs.push({ name: envName, offset: m.index })
  })
  runRegex(REF_FAMILY_RE, (m) => {
    const captured = captureBraceArg(text, m.index + m[0].length - 1, cursor)
    const keys = splitKeys(captured?.text ?? '')
    if (keys.length)
      result.refUsages.push({ keys, offset: m.index, endOffset: captured?.end ?? m.index + m[0].length })
  })
  runRegex(CITE_FAMILY_RE, (m) => {
    const captured = captureBraceArg(text, m.index + m[0].length - 1, cursor)
    const keys = splitKeys(captured?.text ?? '')
    if (keys.length)
      result.citeUsages.push({ keys, offset: m.index, endOffset: captured?.end ?? m.index + m[0].length })
  })
  return result
}

/**
 * @description 解析并提取单文件 LaTeX 文本的结构、引用与配对诊断；解析失败时降级为正则扫描，不抛出。
 * @param text 文件全文。
 * @param report 解析异常的日志回调。
 * @returns 分析结果；ok=false 表示降级扫描（编辑中间态常见）。
 */
export function analyzeLatex(text: string, report: (message: string) => void): LatexAnalysis {
  try {
    return analysisFromAst(text)
  }
  catch (error) {
    // 语法错误（含解析超时）属编辑中间态，静默降级；其余异常记录后仍降级。
    const name = (error as Error)?.name ?? ''
    const hasLocation = Boolean((error as { location?: unknown }).location)
    if (!hasLocation && name !== 'TimeoutError') {
      report(`[latex] 分析器异常，已降级扫描: ${String((error as Error)?.message ?? error)}`)
    }
    try {
      return analysisFromScan(text)
    }
    catch (scanError) {
      report(`[latex] 降级扫描失败: ${String((scanError as Error)?.message ?? scanError)}`)
      return emptyAnalysis()
    }
  }
}

/**
 * @description 把扁平分析条目组装成大纲树：章节按层级嵌套，label/浮动体/公式环境挂最近章节。
 * @param text 用于计算行列位置。
 * @param analysis 分析结果。
 * @returns 树根列表。
 */
export function buildOutlineTree(text: string, analysis: LatexAnalysis): OutlineEntry[] {
  interface Pending { kind: OutlineEntry['kind'], sectionLevel: number, title: string, offset: number, env?: string }
  const pending: Pending[] = [
    ...analysis.sections.map(section => ({
      kind: 'section' as const,
      sectionLevel: section.level,
      title: section.title,
      offset: section.offset,
    })),
    ...analysis.labels.map(label => ({
      kind: 'label' as const,
      sectionLevel: -1,
      title: label.name,
      offset: label.offset,
    })),
    ...analysis.floats.map(float => ({
      kind: 'float' as const,
      sectionLevel: -1,
      title: float.title,
      offset: float.offset,
      env: float.env,
    })),
    ...analysis.mathEnvs.map(env => ({
      kind: 'math' as const,
      sectionLevel: -1,
      title: env.name,
      offset: env.offset,
    })),
  ].sort((a, b) => a.offset - b.offset)
  const roots: OutlineEntry[] = []
  const sectionStack: OutlineEntry[] = []
  for (const item of pending) {
    if (item.kind === 'section') {
      while (sectionStack.length > 0 && sectionStack[sectionStack.length - 1].sectionLevel >= item.sectionLevel)
        sectionStack.pop()
    }
    const parent = sectionStack[sectionStack.length - 1]
    const entry: OutlineEntry = {
      kind: item.kind,
      title: item.title,
      sectionLevel: item.kind === 'section'
        ? item.sectionLevel
        : -1,
      depth: sectionStack.length,
      offset: item.offset,
      position: offsetToLatexPosition(text, item.offset),
      children: [],
      ...(item.env
        ? { env: item.env }
        : {}),
    }
    if (parent)
      parent.children.push(entry)
    else
      roots.push(entry)
    if (item.kind === 'section')
      sectionStack.push(entry)
  }
  return roots
}

/**
 * @description 深度优先展开大纲树为可见行列表。
 */
export function flattenOutlineTree(entries: OutlineEntry[]): OutlineEntry[] {
  const out: OutlineEntry[] = []
  const visit = (list: OutlineEntry[]): void => {
    for (const entry of list) {
      out.push(entry)
      visit(entry.children)
    }
  }
  visit(entries)
  return out
}
