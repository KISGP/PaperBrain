import { mathPlugin } from '@benrbray/prosemirror-math'
import { Extension, InputRule, type JSONContent, type MarkdownToken, Node } from '@tiptap/core'
import { AllSelection, NodeSelection, Selection } from '@tiptap/pm/state'
import { type Editor } from '@tiptap/react'

/**
 * @description 将初始块级公式选区移到相邻可编辑文本。
 */
export function normalizeInitialMathSelection(editor: Editor): void {
  const { selection, doc } = editor.state
  if (
    !(selection instanceof NodeSelection)
    || selection.node.type.name !== 'math_display'
  ) {
    return
  }

  const position = doc.resolve(selection.from)
  const textSelection
    = Selection.findFrom(position, 1, true)
      ?? Selection.findFrom(position, -1, true)
  // 纯公式批注没有可放置的文本光标，改用文档选区以保持公式渲染。
  editor.view.dispatch(
    editor.state.tr.setSelection(textSelection ?? new AllSelection(doc)),
  )
}

/**
 * @description 行内公式节点：以 text* 保存源码，Markdown 定界符为 $…$ 或 \(…\)，delimiter 记录写入定界符用于序列化还原。
 */
export const MathInline = Node.create({
  name: 'math_inline',
  group: 'inline math',
  content: 'text*',
  inline: true,
  atom: true,
  addAttributes() {
    return {
      delimiter: {
        default: 'dollar',
        parseHTML: element =>
          element.getAttribute('data-delimiter') === 'paren'
            ? 'paren'
            : 'dollar',
        renderHTML: attributes => ({
          'data-delimiter': String(attributes.delimiter ?? ''),
        }),
      },
    }
  },
  parseHTML() {
    return [
      { tag: 'math-inline' },
    ]
  },
  renderHTML() {
    return [
      'math-inline',
      { class: 'math-node' },
      0,
    ]
  },
  addInputRules() {
    return [
      new InputRule({
        find: /\$([^$\n]+)\$$/,
        handler: ({ state, range, match }) => {
          const latex = match[1]?.trim()
          if (!latex)
            return null

          const $from = state.doc.resolve(range.from)
          const prefix = $from.parent.textBetween(0, $from.parentOffset)
          if (
            $from.parent.type.spec.code
            || $from.marks().some(mark => mark.type.name === 'inlineCode')
            || isEscapedAt(`${prefix}$`, prefix.length)
            || isEscapedAt(match[0], match[0].length - 1)
            || prefix.endsWith('$')
          ) {
            return null
          }

          state.tr.replaceWith(
            range.from,
            range.to,
            this.type.create(null, state.schema.text(latex)),
          )
        },
      }),
      new InputRule({
        find: /\\\((.+?)\\\)$/,
        handler: ({ state, range, match }) => {
          const latex = match[1]?.trim()
          if (!latex)
            return null

          const $from = state.doc.resolve(range.from)
          const prefix = $from.parent.textBetween(0, $from.parentOffset)
          if (
            $from.parent.type.spec.code
            || $from.marks().some(mark => mark.type.name === 'inlineCode')
            || isEscapedAt(`${prefix}\\(`, prefix.length)
            || isEscapedAt(match[0], match[0].length - 2)
          ) {
            return null
          }

          state.tr.replaceWith(
            range.from,
            range.to,
            this.type.create({ delimiter: 'paren' }, state.schema.text(latex)),
          )
        },
      }),
    ]
  },
  markdownTokenName: 'math_inline',
  markdownTokenizer: {
    name: 'math_inline',
    level: 'inline',
    start: (src) => {
      let dollarIndex = -1
      for (
        let index = src.indexOf('$');
        index >= 0;
        index = src.indexOf('$', index + 1)
      ) {
        if (
          src[index + 1] !== '$'
          && src[index - 1] !== '$'
          && !isEscapedAt(src, index)
        ) {
          dollarIndex = index
          break
        }
      }
      let parenIndex = -1
      for (
        let index = src.indexOf('\\(');
        index >= 0;
        index = src.indexOf('\\(', index + 1)
      ) {
        if (!isEscapedAt(src, index)) {
          parenIndex = index
          break
        }
      }
      if (parenIndex === -1 || (dollarIndex !== -1 && dollarIndex < parenIndex)) {
        return dollarIndex
      }
      return parenIndex
    },
    tokenize: (src) => {
      if (src[0] === '$' && src[1] !== '$' && !isEscapedAt(src, 0)) {
        for (let index = 1; index < src.length; index += 1) {
          if (src[index] !== '$' || isEscapedAt(src, index))
            continue
          if (src[index - 1] === '$' || src[index + 1] === '$')
            continue
          const text = src.slice(1, index)
          if (!text.trim() || text.includes('\n'))
            return undefined
          return {
            type: 'math_inline',
            raw: src.slice(0, index + 1),
            text,
          }
        }
        return undefined
      }
      if (src.startsWith('\\(') && !isEscapedAt(src, 0)) {
        for (
          let index = src.indexOf('\\)', 2);
          index >= 0;
          index = src.indexOf('\\)', index + 1)
        ) {
          if (isEscapedAt(src, index))
            continue
          const text = src.slice(2, index)
          if (!text.trim() || text.includes('\n'))
            return undefined
          return {
            type: 'math_inline',
            raw: src.slice(0, index + 2),
            text,
            delimiter: 'paren',
          }
        }
      }
      return undefined
    },
  },
  parseMarkdown(token: MarkdownToken) {
    const text = String(token.text ?? '')
    return {
      type: 'math_inline',
      attrs: {
        delimiter: token.delimiter === 'paren'
          ? 'paren'
          : 'dollar',
      },
      content: text
        ? [
            { type: 'text', text },
          ]
        : [],
    }
  },
  renderMarkdown(node: JSONContent) {
    const latex = (node.content ?? [])
      .map(child => child.text ?? '')
      .join('')
    return node.attrs?.delimiter === 'paren'
      ? `\\(${latex}\\)`
      : `$${latex}$`
  },
})

/**
 * @description 块级公式节点：支持多行源码，Markdown 定界符为 $$…$$ 或 \[…\]，delimiter 记录写入定界符用于序列化还原。
 */
export const MathDisplay = Node.create({
  name: 'math_display',
  group: 'block math',
  content: 'text*',
  atom: true,
  code: true,
  addAttributes() {
    return {
      delimiter: {
        default: 'dollar',
        parseHTML: element =>
          element.getAttribute('data-delimiter') === 'paren'
            ? 'paren'
            : 'dollar',
        renderHTML: attributes => ({
          'data-delimiter': String(attributes.delimiter ?? ''),
        }),
      },
    }
  },
  parseHTML() {
    return [
      { tag: 'math-display' },
    ]
  },
  renderHTML() {
    return [
      'math-display',
      { class: 'math-node' },
      0,
    ]
  },
  addInputRules() {
    return [
      new InputRule({
        find: /^\$\$([\s\S]+)\$\$$/,
        handler: ({ state, range, match }) => {
          const latex = match[1]?.trim()
          if (!latex)
            return null

          const $from = state.doc.resolve(range.from)
          if (
            !$from.parent.isTextblock
            || $from.parent.type.spec.code
            || $from.marks().some(mark => mark.type.name === 'inlineCode')
            || range.from !== $from.start()
            || range.to !== $from.end()
            || isEscapedAt(match[0], match[0].length - 2)
          ) {
            return null
          }

          const parent = $from.node(-1)
          const index = $from.index(-1)
          if (!parent.canReplaceWith(index, index + 1, this.type))
            return null
          state.tr.replaceWith(
            $from.before(),
            $from.after(),
            this.type.create(null, state.schema.text(latex)),
          )
        },
      }),
      new InputRule({
        find: /^\\\[([\s\S]+)\\\]$/,
        handler: ({ state, range, match }) => {
          const latex = match[1]?.trim()
          if (!latex)
            return null

          const $from = state.doc.resolve(range.from)
          if (
            !$from.parent.isTextblock
            || $from.parent.type.spec.code
            || $from.marks().some(mark => mark.type.name === 'inlineCode')
            || range.from !== $from.start()
            || range.to !== $from.end()
            || isEscapedAt(match[0], match[0].length - 2)
          ) {
            return null
          }

          const parent = $from.node(-1)
          const index = $from.index(-1)
          if (!parent.canReplaceWith(index, index + 1, this.type))
            return null
          state.tr.replaceWith(
            $from.before(),
            $from.after(),
            this.type.create({ delimiter: 'paren' }, state.schema.text(latex)),
          )
        },
      }),
      new InputRule({
        find: /^\$\$\s+$/,
        handler: ({ state, range }) => {
          const $from = state.doc.resolve(range.from)
          if (!$from.parent.isTextblock || $from.parent.type.spec.code)
            return null

          const parent = $from.node(-1)
          const index = $from.index(-1)
          if (!parent.canReplaceWith(index, index + 1, this.type))
            return null

          const position = $from.before()
          const tr = state.tr.replaceWith(
            position,
            $from.after(),
            this.type.create(),
          )
          tr.setSelection(NodeSelection.create(tr.doc, position))
        },
      }),
    ]
  },
  markdownTokenName: 'math_display',
  markdownTokenizer: {
    name: 'math_display',
    level: 'block',
    start: (src) => {
      const match = /^ {0,3}(?:\$\$|\\\[)/m.exec(src)
      return match?.index ?? -1
    },
    tokenize: (src) => {
      const multiline
        = /^ {0,3}\$\$[ \t]*\r?\n([\s\S]*?)\r?\n {0,3}\$\$[ \t]*(?:\r?\n|$)/.exec(
          src,
        )
      const singleLine
        = /^ {0,3}\$\$([^\r\n]+?)\$\$[ \t]*(?:\r?\n|$)/.exec(src)
      const parenMultiline
        = /^ {0,3}\\\[[ \t]*\r?\n([\s\S]*?)\r?\n {0,3}\\\][ \t]*(?:\r?\n|$)/.exec(
          src,
        )
      const parenSingleLine
        = /^ {0,3}\\\[([^\r\n]+?)\\\][ \t]*(?:\r?\n|$)/.exec(src)
      const parenMatch = parenMultiline ?? parenSingleLine
      const match = multiline ?? singleLine ?? parenMatch
      if (!match)
        return undefined

      return {
        type: 'math_display',
        raw: match[0],
        text: String(match[1] ?? '').trim(),
        delimiter: match === parenMatch
          ? 'paren'
          : undefined,
      }
    },
  },
  parseMarkdown(token: MarkdownToken) {
    const text = String(token.text ?? '')
    return {
      type: 'math_display',
      attrs: {
        delimiter: token.delimiter === 'paren'
          ? 'paren'
          : 'dollar',
      },
      content: text
        ? [
            { type: 'text', text },
          ]
        : [],
    }
  },
  renderMarkdown(node: JSONContent) {
    const latex = (node.content ?? [])
      .map(child => child.text ?? '')
      .join('')
    return node.attrs?.delimiter === 'paren'
      ? `\\[\n${latex}\n\\]`
      : `$$\n${latex}\n$$`
  },
})

/**
 * @description 安装 ProseMirror 数学插件，为公式节点提供渲染和源码编辑视图。
 */
export const ProseMirrorMath = Extension.create({
  name: 'proseMirrorMath',
  addProseMirrorPlugins() {
    return [mathPlugin]
  },
})

function isEscapedAt(text: string, index: number): boolean {
  let slashes = 0
  for (let cursor = index - 1; cursor >= 0 && text[cursor] === '\\'; cursor -= 1)
    slashes += 1
  return slashes % 2 === 1
}

/**
 * @description 插入空公式并定位编辑光标。
 */
export function insertEmptyMath(
  editor: Editor,
  type: 'math_inline' | 'math_display',
): boolean {
  const initialPosition = editor.state.selection.from
  if (!editor.commands.insertContent({ type }))
    return false

  let nodePosition: number | null = null
  let bestDistance = Number.POSITIVE_INFINITY
  const cursorPosition = editor.state.selection.from
  editor.state.doc.descendants((node, position) => {
    if (node.type.name !== type)
      return true
    const distance
      = Math.abs(position - initialPosition) + Math.abs(position - cursorPosition)
    if (distance < bestDistance) {
      nodePosition = position
      bestDistance = distance
    }
    return false
  })

  return (
    nodePosition === null || editor.commands.setNodeSelection(nodePosition)
  )
}
