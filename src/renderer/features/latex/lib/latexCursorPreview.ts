import { type editor, type IPosition } from 'monaco-editor'

interface Preview {
  start: number
  end: number
  kind: 'math' | 'image' | 'table'
  body: string
}

const cache = new WeakMap<editor.ITextModel, { version: number, items: Preview[] }>()

function scan(source: string) {
  const items: Preview[] = []
  // 保留注释占用的偏移，确保与 Monaco 的位置一致。
  const text = source.replace(/\\[\\%]|%[^\r\n]*/g, s => s.startsWith('%')
    ? ' '.repeat(s.length)
    : s)
  const tokens = /\\includegraphics\*?\s*(?:\[[^\]]*\]\s*)?\{([^{}]+)\}|\\begin\s*\{(equation\*?|align\*?|gather\*?|displaymath|math|tabular\*?|tabularx|longtable)\}|\$\$?|\\./g
  for (const match of text.matchAll(tokens)) {
    const [token, path, env] = match
    const start = match.index
    if (start < (items.at(-1)?.end ?? 0))
      continue
    const from = start + token.length
    if (path) {
      items.push({
        kind: 'image',
        body: path.trim(),
        start,
        end: from,
      })
      continue
    }
    const closer = env
      ? `\\end{${env}}`
      : ({
          '\\(': '\\)',
          '\\[': '\\]',
          '$': '$',
          '$$': '$$',
        } as Record<string, string>)[token]
    if (!closer)
      continue
    const window = text.slice(from, from + 24000)
    let index = window.indexOf(closer)
    while (index >= 0 && window[index - 1] === '\\' && window[index - 2] !== '\\')
      index = window.indexOf(closer, index + 1)
    if (index < 0 || (token === '$' && window.slice(0, index).includes('\n')))
      continue
    let body = window.slice(0, index).trim()
    const table = /^(?:tabular|longtable)/.test(env)
    if (table) {
      body = body.replace(/^\[[^\]]*\]\s*/, '')
      for (let n = env === 'tabular' || env === 'longtable'
        ? 1
        : 2; n > 0 && body.startsWith('{'); n--) {
        let depth = 0
        for (let i = 0; i < body.length; i++) {
          if (body[i] === '{')
            depth++
          if (body[i] === '}' && --depth === 0) {
            body = body.slice(i + 1).trim()
            break
          }
        }
      }
    }
    else {
      // 外层公式不能跨过另一组公式边界去匹配后文的结束符。
      if (/(?:^|[^\\])(?:\\\\)*\\(?:[[\]()]|(?:begin|end)\s*\{(?:equation\*?|align\*?|gather\*?|displaymath|math)\})/.test(body))
        continue
      body = body.replace(/\\(?:label|tag)\{[^{}]*\}|\\(?:nonumber|notag)\b/g, '')
      if (/^(?:align|gather)/.test(env)) {
        const name = env.startsWith('align')
          ? 'aligned'
          : 'gathered'
        body = `\\begin{${name}}${body}\\end{${name}}`
      }
    }
    if (body) {
      items.push({
        kind: table ? 'table' : 'math',
        body,
        start,
        end: from + index + closer.length,
      })
    }
  }
  return items
}

/**
 * @description 按文档版本缓存预览范围，定位光标所在的公式、图片或表格。
 */
export function latexPreviewAt(model: editor.ITextModel, position: IPosition) {
  const version = model.getVersionId()
  let entry = cache.get(model)
  if (entry?.version !== version) {
    entry = {
      version,
      items: scan(model.getValue()),
    }
    cache.set(model, entry)
  }
  const offset = model.getOffsetAt(position)
  return entry.items.find(item => item.start <= offset && offset < item.end)
}
