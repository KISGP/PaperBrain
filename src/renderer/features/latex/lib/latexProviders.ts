import * as monaco from 'monaco-editor'
import { LATEX_COMMAND_MAP, LATEX_COMMANDS, LATEX_ENVIRONMENT_MAP, LATEX_ENVIRONMENTS } from './latexCommands'
import { getLatexFoldingRanges } from './latexFolding'
import { getLatexWorkspaceFiles, getWorkspaceBibKeyRefs, getWorkspaceLabelRefs } from './latexWorkspaceIndex'

const CONTEXT_WINDOW_CHARS = 300

// 各场景的触发上下文；锚定光标前文本结尾。
const ENV_CONTEXT_RE = /\\(?:begin|end)\s*\{([^{}]*)$/
const LABEL_CONTEXT_RE = /\\(?:ref|eqref|cref|Cref|autoref|pageref|vref|Vref|nameref)\*?\s*\{([^{}]*)$/
const CITE_CONTEXT_RE = /\\(?:cite|citep|citet|citealp|citeauthor|citeyear|citeyearpar|footcite|footfullcite|textcite|parencite|autocite|nocite|Citep|Citet|Citeauthor|Textcite|Parencite)\*?\s*(?:(?:\[[^\]]*\])+\s*)?\{([^{}]*)$/
const INPUT_CONTEXT_RE = /\\(?:input|include)\s*\{([^{}]*)$/
const BIBFILE_CONTEXT_RE = /\\(?:bibliography|nobibliography|addbibresource)\*?\s*\{([^{}]*)$/
const GRAPHICS_CONTEXT_RE = /\\includegraphics\s*(?:(?:\[[^\]]*\])+\s*)?\{([^{}]*)$/
const COMMAND_CONTEXT_RE = /\\([a-z@]+)$/i
const BARE_BACKSLASH_RE = /\\$/

const INPUT_FILE_RE = /\.tex$/i
const BIB_FILE_RE = /\.bib$/i
const GRAPHICS_FILE_RE = /\.(?:png|jpe?g|gif|webp|bmp|pdf|eps)$/i

let providersRegistered = false
const foldingCache = new WeakMap<monaco.editor.ITextModel, { version: number, ranges: monaco.languages.FoldingRange[] }>()

/**
 * @description 光标前文本是否处于数学模式（$ 奇偶性 + 未闭合 \( 的近似判定；仅影响排序不影响可用性）。
 */
function isInMathContext(before: string): boolean {
  let dollars = 0
  for (let i = 0; i < before.length; i++) {
    if (before[i] === '\\') {
      i++
      continue
    }
    if (before[i] === '$')
      dollars++
  }
  if (dollars % 2 === 1)
    return true
  const opens = (before.match(/\\\(/g) ?? []).length
  const closes = (before.match(/\\\)/g) ?? []).length
  return opens > closes
}

/**
 * @description 构造覆盖光标前已输入片段的替换范围。
 */
function typedRange(model: monaco.editor.ITextModel, offset: number, typedLength: number, position: monaco.Position): monaco.IRange {
  const start = typedLength > 0
    ? model.getPositionAt(offset - typedLength)
    : position
  return {
    startLineNumber: start.lineNumber,
    startColumn: start.column,
    endLineNumber: position.lineNumber,
    endColumn: position.column,
  }
}

/**
 * @description 取逗号分隔组内光标前的最后一段（\cite{a,b|} 的 b）。
 */
function lastSegment(group: string): string {
  const index = group.lastIndexOf(',')
  return index === -1
    ? group
    : group.slice(index + 1)
}

/**
 * @description 工作区文件路径补全条目。
 */
function pathSuggestions(
  filter: (path: string) => boolean,
  range: monaco.IRange,
): monaco.languages.CompletionItem[] {
  return getLatexWorkspaceFiles()
    .filter(entry => !entry.directory && !entry.path.startsWith('.') && filter(entry.path))
    .map(entry => ({
      label: entry.path,
      kind: monaco.languages.CompletionItemKind.File,
      detail: '工作区文件',
      insertText: entry.path,
      range,
    }))
}

/**
 * @description LaTeX 语言补全：按光标上下文分派命令、环境、标签、文献键与文件路径。
 */
function provideCompletionItems(
  model: monaco.editor.ITextModel,
  position: monaco.Position,
): monaco.languages.CompletionList {
  const offset = model.getOffsetAt(position)
  const windowStart = model.getPositionAt(Math.max(0, offset - CONTEXT_WINDOW_CHARS))
  const before = model.getValueInRange({
    startLineNumber: windowStart.lineNumber,
    startColumn: windowStart.column,
    endLineNumber: position.lineNumber,
    endColumn: position.column,
  })
  const inMath = isInMathContext(before)
  const suggestions: monaco.languages.CompletionItem[] = []

  const envMatch = ENV_CONTEXT_RE.exec(before)
  if (envMatch) {
    const typed = lastSegment(envMatch[1])
    const range = typedRange(model, offset, typed.length, position)
    suggestions.push(...LATEX_ENVIRONMENTS.map((entry, index) => ({
      label: entry.name,
      kind: monaco.languages.CompletionItemKind.Module,
      detail: entry.description,
      insertText: entry.name,
      sortText: `${(entry.category === 'Mathematics') === inMath
        ? '0'
        : '1'}${String(index).padStart(4, '0')}`,
      range,
    })))
    return { suggestions }
  }

  const labelMatch = LABEL_CONTEXT_RE.exec(before)
  if (labelMatch) {
    const typed = lastSegment(labelMatch[1])
    const range = typedRange(model, offset, typed.length, position)
    suggestions.push(...getWorkspaceLabelRefs().map((ref, index) => ({
      label: ref.label.name,
      kind: monaco.languages.CompletionItemKind.Variable,
      detail: `标签 · ${ref.fileName}`,
      insertText: ref.label.name,
      sortText: String(index).padStart(4, '0'),
      range,
    })))
    return { suggestions }
  }

  const citeMatch = CITE_CONTEXT_RE.exec(before)
  if (citeMatch) {
    const typed = lastSegment(citeMatch[1])
    const range = typedRange(model, offset, typed.length, position)
    suggestions.push(...getWorkspaceBibKeyRefs().map((ref, index) => ({
      label: ref.entry.key,
      kind: monaco.languages.CompletionItemKind.Value,
      detail: ref.entry.title || `文献 · ${ref.fileName}`,
      insertText: ref.entry.key,
      sortText: String(index).padStart(4, '0'),
      range,
    })))
    return { suggestions }
  }

  const inputMatch = INPUT_CONTEXT_RE.exec(before)
  if (inputMatch) {
    const typed = lastSegment(inputMatch[1])
    const range = typedRange(model, offset, typed.length, position)
    return {
      suggestions: pathSuggestions(path => INPUT_FILE_RE.test(path), range),
    }
  }

  const bibfileMatch = BIBFILE_CONTEXT_RE.exec(before)
  if (bibfileMatch) {
    const typed = lastSegment(bibfileMatch[1])
    const range = typedRange(model, offset, typed.length, position)
    return {
      suggestions: pathSuggestions(path => BIB_FILE_RE.test(path), range),
    }
  }

  const graphicsMatch = GRAPHICS_CONTEXT_RE.exec(before)
  if (graphicsMatch) {
    const typed = lastSegment(graphicsMatch[1])
    const range = typedRange(model, offset, typed.length, position)
    return {
      suggestions: pathSuggestions(path => GRAPHICS_FILE_RE.test(path), range),
    }
  }

  const commandMatch = COMMAND_CONTEXT_RE.exec(before)
  const commandEscaped = commandMatch
    ? commandMatch.index > 0 && before[commandMatch.index - 1] === '\\'
    : false
  const bareBackslash = !commandMatch && !commandEscaped && BARE_BACKSLASH_RE.test(before) && !before.endsWith('\\\\')
  if ((commandMatch && !commandEscaped) || bareBackslash) {
    const typed = commandMatch && !commandEscaped
      ? commandMatch[1]
      : ''
    const range = typedRange(model, offset, typed.length, position)
    suggestions.push(...LATEX_COMMANDS.map((entry, index) => ({
      label: entry.name,
      kind: monaco.languages.CompletionItemKind.Function,
      detail: entry.description,
      insertText: entry.snippet ?? entry.name,
      insertTextRules: entry.snippet
        ? monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet
        : undefined,
      filterText: entry.name,
      sortText: `${(entry.category === 'Mathematics') === inMath
        ? '0'
        : '1'}${String(index).padStart(4, '0')}`,
      range,
    })))
  }
  return { suggestions }
}

/**
 * @description LaTeX 语言悬停：命令与环境名的中文一句话说明。
 */
function provideHover(
  model: monaco.editor.ITextModel,
  position: monaco.Position,
): monaco.languages.Hover | null {
  const word = model.getWordUntilPosition(position)
  if (!word.word)
    return null
  const line = model.getLineContent(position.lineNumber)
  const before = line.slice(0, word.startColumn - 1)
  const range = {
    startLineNumber: position.lineNumber,
    startColumn: word.startColumn,
    endLineNumber: position.lineNumber,
    endColumn: word.endColumn,
  }
  const envMatch = /\\(?:begin|end)\s*\{[^{}]*$/.exec(before)
  if (envMatch) {
    const entry = LATEX_ENVIRONMENT_MAP.get(word.word)
    if (!entry)
      return null
    const contents = [entry.description]
    if (entry.package)
      contents.push('', `需要宏包：\`${entry.package}\``)
    return {
      range,
      contents: [
        {
          value: contents.join('\n'),
        },
      ],
    }
  }
  if (!before.endsWith('\\') || before.endsWith('\\\\'))
    return null
  const entry = LATEX_COMMAND_MAP.get(word.word)
  if (!entry)
    return null
  const contents = [`**\\${word.word}**${entry.signature
    ? ` \`${entry.signature}\``
    : ''}`, '', entry.description]
  if (entry.package)
    contents.push('', `需要宏包：\`${entry.package}\``)
  return {
    range,
    contents: [
      {
        value: contents.join('\n'),
      },
    ],
  }
}

/**
 * @description 注册 LaTeX 语言的补全、悬停和折叠提供器（每个渲染进程只注册一次）。
 */
export function ensureLatexProvidersRegistered(): void {
  if (providersRegistered)
    return
  providersRegistered = true
  monaco.languages.registerCompletionItemProvider('latex', {
    triggerCharacters: ['\\', '{'],
    provideCompletionItems: (model, position) => provideCompletionItems(model, position),
  })
  monaco.languages.registerHoverProvider('latex', {
    provideHover: (model, position) => provideHover(model, position),
  })
  monaco.languages.registerFoldingRangeProvider('latex', {
    provideFoldingRanges: (model, _context, token) => {
      if (token.isCancellationRequested || model.isDisposed() || /\.(?:bib|bst)$/i.test(model.uri.path))
        return []
      const version = model.getVersionId()
      const cached = foldingCache.get(model)
      if (cached?.version === version)
        return cached.ranges
      const ranges = getLatexFoldingRanges(model.getValue())
      foldingCache.set(model, { version, ranges })
      return ranges
    },
  })
}
