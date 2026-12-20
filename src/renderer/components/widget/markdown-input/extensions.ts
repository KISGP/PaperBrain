import { Indent } from '@docs.plus/extension-indent'
import { Mermaid } from '@docs.plus/extension-mermaid'
import { createMarkdownHyperlink } from '@renderer/components/widget/markdown-input/hyperlink'
import { createHyperMultimediaExtensions, type MarkdownImageContext } from '@renderer/components/widget/markdown-input/images'
import { MathDisplay, MathInline, ProseMirrorMath } from '@renderer/components/widget/markdown-input/math'
import { countMarkdownWords } from '@renderer/components/widget/markdown-input/word-count'
import { MarkdownZoom, type MarkdownZoomOptions } from '@renderer/components/widget/markdown-input/zoom'
import { readMdIndentWidth } from '@renderer/lib/mdIndentPref'
import { buildMdShortcutExtensions, EMPTY_MD_SHORTCUT_DIFF, type MdShortcutDiff } from '@renderer/lib/mdShortcuts'
import { sanitizeFootnoteLabel } from '@shared/lib/markdownFootnotes'
import { type AnyExtension, type Editor, type MarkdownToken, mergeAttributes, Node } from '@tiptap/core'
import { Details, DetailsContent, DetailsSummary } from '@tiptap/extension-details'
import { Document } from '@tiptap/extension-document'
import { FindAndReplace } from '@tiptap/extension-find-and-replace'
import { type Level } from '@tiptap/extension-heading'
import { Highlight } from '@tiptap/extension-highlight'
import { HorizontalRule } from '@tiptap/extension-horizontal-rule'
import { ListItem, ListKeymap } from '@tiptap/extension-list'
import { Paragraph } from '@tiptap/extension-paragraph'
import Placeholder from '@tiptap/extension-placeholder'
import { Subscript } from '@tiptap/extension-subscript'
import { Superscript } from '@tiptap/extension-superscript'
import { TableKit } from '@tiptap/extension-table'
import { type TableOfContentDataItem, TableOfContents } from '@tiptap/extension-table-of-contents'
import { Text } from '@tiptap/extension-text'
import { BackgroundColor, Color, TextStyle } from '@tiptap/extension-text-style'
import { CharacterCount, Dropcursor, Gapcursor, TrailingNode } from '@tiptap/extensions'
import { Markdown } from '@tiptap/markdown'
import DOMPurify from 'dompurify'
import '@docs.plus/extension-hypermultimedia/styles.css'
import '@docs.plus/extension-hyperlink/hovercard.css'
import '@docs.plus/extension-hyperlink/styles.css'
import '@docs.plus/extension-mermaid/styles.css'
import '@benrbray/prosemirror-math/dist/prosemirror-math.css'

/**
 * @description 限制图表中允许的元素与外部引用。
 */
const MarkdownMermaid = Mermaid.configure({
  helpLink: false,
  sanitize: svg => DOMPurify.sanitize(svg, {
    USE_PROFILES: { svg: true },
    ADD_ATTR: ['role'],
    FORBID_TAGS: ['style', 'a', 'image', 'use'],
    FORBID_ATTR: ['href', 'xlink:href'],
    RETURN_DOM_FRAGMENT: true,
  }),
})

/**
 * @description 标题扩展启用的层级。
 */
const HEADING_LEVELS: Level[] = [1, 2, 3]

/**
 * @description 按用户设置配置缩进。
 */
function createMarkdownIndent() {
  const width = readMdIndentWidth()
  return Indent.configure({
    indentChars: width === 'tab'
      ? '\t'
      : ' '.repeat(width),
  })
}

/**
 * @description 创建两个编辑器共用的基础扩展。
 */
function createMarkdownBaseExtensions(): AnyExtension[] {
  return [
    Document,
    Dropcursor,
    Gapcursor,
    HorizontalRule,
    ListItem,
    ListKeymap,
    Paragraph,
    Text,
    TrailingNode,
  ]
}

/**
 * @description doc 模式的 textStyle mark 序列化规则：官方 Markdown 序列化器对无 renderMarkdown 规则的。
 * mark 直接丢输出，颜色/背景色会静默丢失，故在 textStyle 上补 span 内联样式规则——
 * md 文件持久化为 <span style="color:…;background-color:…">，解析侧经 TextStyle 的
 * span parseHTML 规则往返；无任何样式属性时不包 span，维持纯 markdown 输出。
 */
const DocTextStyle = TextStyle.extend({
  renderMarkdown: (node, h) => {
    const attrs = node.attrs ?? {}
    const color
      = typeof attrs.color === 'string' && attrs.color
        ? attrs.color
        : ''
    const backgroundColor
      = typeof attrs.backgroundColor === 'string' && attrs.backgroundColor
        ? attrs.backgroundColor
        : ''
    const style = [
      color
        ? `color: ${color}`
        : '',
      backgroundColor
        ? `background-color: ${backgroundColor}`
        : '',
    ]
      .filter(Boolean)
      .join('; ')
    if (!style)
      return h.renderChildren(node)
    return `<span style="${style.replaceAll('"', '&quot;')}">${h.renderChildren(node)}</span>`
  },
})

/**
 * @description doc 模式的 subscript 序列化规则：官方无规则会丢输出，落盘为 <sub>（解析侧经 sub parseHTML 规则往返）。
 */
const DocSubscript = Subscript.extend({
  renderMarkdown: (node, h) => `<sub>${h.renderChildren(node)}</sub>`,
})

/**
 * @description doc 模式的 superscript 序列化规则：同 DocSubscript，落盘为 <sup>。
 */
const DocSuperscript = Superscript.extend({
  renderMarkdown: (node, h) => `<sup>${h.renderChildren(node)}</sup>`,
})

/**
 * @description doc 模式的 details 序列化规则：官方无规则会丢结构，落盘为。
 * <details><summary>…</summary>正文</details>；
 * 正文取自 detailsContent 子节点的块级内容，open 态随 persist 配置进 md 文件。
 */
const DocDetails = Details.extend({
  // HTML 块会在空行处被 Markdown 分词器截断，整体读取后再解析正文。
  markdownTokenizer: {
    name: 'details',
    level: 'block',
    start: src => src.search(/^ {0,3}<details(?=[\s>])/im),
    tokenize: (src, _tokens, lexer) => {
      const opening = /^ {0,3}<details(?=[\s>])([^>]*)>/i.exec(src)
      if (!opening)
        return undefined
      // 围栏长度用于匹配对应的结束围栏。
      // eslint-disable-next-line regexp/optimal-quantifier-concatenation -- 需要保留完整围栏长度。
      const tags = /^[ \t]{0,3}(\x60{3,}|~{3,})[^\n]*|\x60+[^\n\x60]*\x60+|<\/?details(?=[\s>])[^>]*>/gim
      tags.lastIndex = opening[0].length
      let depth = 1
      let fence = ''
      for (let tag = tags.exec(src); tag; tag = tags.exec(src)) {
        if (tag[1]) {
          if (!fence)
            fence = tag[1]
          else if (tag[1][0] === fence[0] && tag[1].length >= fence.length && tag[0].trim() === tag[1])
            fence = ''
          continue
        }
        if (fence || tag[0].startsWith('\x60'))
          continue
        depth += /^<\//.test(tag[0])
          ? -1
          : 1
        if (depth)
          continue
        const inner = src.slice(opening[0].length, tag.index)
        const summary = /^\s*<summary(?:\s[^>]*)?>([\s\S]*?)<\/summary\s*>/i.exec(inner)
        if (!summary)
          return undefined
        const body = inner.slice(summary[0].length)
          .replace(/^(?:[ \t]*\r?\n)+/, '')
          .replace(/(?:\r?\n[ \t]*)+$/, '')
        const tokens = body
          ? lexer.blockTokens(body)
          : []
        return {
          type: 'details',
          raw: src.slice(0, tags.lastIndex),
          open: /(?:^|\s)open(?:\s|=|$)/i.test(opening[1]),
          summaryTokens: lexer.inlineTokens(summary[1]),
          tokens,
        }
      }
      return undefined
    },
  },
  parseMarkdown: (token, h) => {
    const body = h.parseBlockChildren?.(token.tokens ?? []) ?? h.parseChildren(token.tokens ?? [])
    const summaryTokens = token.summaryTokens as MarkdownToken[] | undefined
    if (!body.length)
      body.push(h.createNode('paragraph'))
    return h.createNode('details', { open: !!token.open }, [
      h.createNode('detailsSummary', {}, h.parseInline(summaryTokens ?? [])),
      h.createNode('detailsContent', {}, body),
    ])
  },
  renderMarkdown: (node, h) => {
    const children = node.content ?? []
    const summary = children.find(c => c.type === 'detailsSummary')
    const content = children.find(c => c.type === 'detailsContent')
    const summaryMd = summary?.content?.length
      ? h.renderChildren(summary.content)
      : ''
    const bodyMd = content?.content?.length
      ? h.renderChildren(content.content, '\n\n')
      : ''
    const open = node.attrs?.open ? ' open' : ''
    return `<details${open}>\n<summary>${summaryMd}</summary>${bodyMd
      ? `\n\n${bodyMd}\n\n`
      : '\n'}</details>`
  },
})

/**
 * @description standalone 键位 owner 扩展的 doc 变体（动作 id → 变体扩展，由 mdShortcuts 装配进编辑器）。
 */
const DOC_MD_VARIANTS: Record<string, AnyExtension> = {
  highlight: Highlight,
  subscript: DocSubscript,
  superscript: DocSuperscript,
}

let cachedFootnoteExtensions: AnyExtension[] | null = null

/**
 * @description 组装脚注引用与脚注定义扩展。
 * @returns 脚注引用与定义节点扩展。
 */
function createFootnoteExtensions(): AnyExtension[] {
  if (!cachedFootnoteExtensions) {
    const footnoteReference = Node.create({
      name: 'footnoteReference',
      group: 'inline',
      inline: true,
      atom: true,
      selectable: false,
      addAttributes() {
        return {
          label: { default: '' },
        }
      },
      renderHTML({ node }) {
        const label = sanitizeFootnoteLabel(String(node.attrs.label ?? ''))
        return [
          'a',
          {
            href: `#fn-${label}`,
            class:
              'md-footnote-reference text-accent underline decoration-dotted underline-offset-2',
          },
          `[${label}]`,
        ]
      },
      markdownTokenName: 'footnoteReference',
      markdownTokenizer: {
        name: 'footnoteReference',
        level: 'inline',
        start: src => src.indexOf('[^'),
        tokenize: (src) => {
          const match = /^\[\^([\w-]+)\]/.exec(src)
          if (!match)
            return undefined
          return { type: 'footnoteReference', raw: match[0], label: match[1] }
        },
      },
      parseMarkdown(token: MarkdownToken) {
        return {
          type: 'footnoteReference',
          attrs: {
            label: String(token.label ?? ''),
          },
        }
      },
      renderMarkdown(node) {
        return `[^${sanitizeFootnoteLabel(String(node.attrs?.label ?? ''))}]`
      },
    })

    const footnoteDefinition = Node.create({
      name: 'footnoteDefinition',
      group: 'block',
      content: 'text*',
      selectable: false,
      defining: true,
      addAttributes() {
        return {
          label: {
            default: '',
            renderHTML: () => ({}),
          },
        }
      },
      renderHTML({ node, HTMLAttributes }) {
        const label = sanitizeFootnoteLabel(String(node.attrs.label ?? ''))
        return [
          'div',
          mergeAttributes(HTMLAttributes, {
            id: `fn-${label}`,
            class:
              'md-footnote-definition my-3 border-t border-hairline pt-2 text-md',
          }),
          [
            'sup',
            { class: 'mr-2 text-faint' },
            `[${label}]`,
          ],
          ['span', {}, 0],
        ]
      },
      markdownTokenName: 'footnoteDefinition',
      markdownTokenizer: {
        name: 'footnoteDefinition',
        level: 'block',
        start: (src) => {
          const match = /^ {0,3}\[\^[\w-]+\]:/m.exec(src)
          return match?.index ?? -1
        },
        tokenize: (src) => {
          const match = /^ {0,3}\[\^([\w-]+)\]:[ \t]*([^\n]*)/.exec(
            src,
          )
          if (!match)
            return undefined
          return {
            type: 'footnoteDefinition',
            raw: match[0],
            label: match[1],
            body: match[2],
          }
        },
      },
      parseMarkdown(token: MarkdownToken) {
        return {
          type: 'footnoteDefinition',
          attrs: {
            label: String(token.label ?? ''),
          },
          content: token.body
            ? [
                {
                  type: 'text',
                  text: String(token.body),
                },
              ]
            : [],
        }
      },
      renderMarkdown(node, helpers) {
        const label = sanitizeFootnoteLabel(String(node.attrs?.label ?? ''))
        const body = helpers.renderChildren(node).replace(/\s+/g, ' ').trim()
        return `[^${label}]: ${body}`
      },
    })

    cachedFootnoteExtensions = [footnoteReference, footnoteDefinition]
  }

  return cachedFootnoteExtensions
}

type MarkdownEditorMode = 'standard' | 'document' | 'card'

interface MarkdownEditorOptions {
  mode: MarkdownEditorMode
  getEditor: () => Editor | null
  getImageContext: () => MarkdownImageContext
  imageEditing?: boolean
  placeholder?: string
  mdDiff?: MdShortcutDiff
  onFindToggle?: () => void
  onTocToggle?: () => void
  onTocChange?: (toc: TableOfContentDataItem[]) => void
  zoom?: MarkdownZoomOptions
}

/**
 * @description 按编辑场景组装扩展，统一 Markdown 解析和快捷键注册顺序。
 * @param options 编辑模式、实时上下文读取函数与文档操作回调。
 * @returns 当前编辑器的有序扩展列表。
 */
export function createMarkdownEditorExtensions(options: MarkdownEditorOptions): AnyExtension[] {
  const doc = options.mode === 'document'
  const card = options.mode === 'card'
  const shortcuts = buildMdShortcutExtensions(options.mdDiff ?? EMPTY_MD_SHORTCUT_DIFF, {
    headingLevels: HEADING_LEVELS,
    doc: doc || card,
    docVariants: DOC_MD_VARIANTS,
    onFindToggle: doc ? options.onFindToggle : undefined,
    onTocToggle: doc ? options.onTocToggle : undefined,
  })
  const extensions = [
    ...createMarkdownBaseExtensions(),
    createMarkdownIndent(),
    createMarkdownHyperlink(options.getEditor),
    ...createHyperMultimediaExtensions(options.getImageContext, options.imageEditing),
    ...createFootnoteExtensions(),
    ...shortcuts.extensions,
  ]
  if (!card)
    extensions.push(Placeholder.configure({ placeholder: options.placeholder ?? '' }))
  extensions.push(
    Markdown.configure({
      markedOptions: { breaks: true },
    }),
    MathInline,
    MathDisplay,
    ProseMirrorMath,
    MarkdownMermaid,
  )
  if (doc || card)
    extensions.push(TableKit)
  if (doc || card) {
    // 卡片与文档共用格式规则，避免卡片重新编辑时丢失样式。
    extensions.push(
      CharacterCount.configure({ wordCounter: countMarkdownWords }),
      DocTextStyle,
      Color,
      BackgroundColor,
    )
  }
  if (doc) {
    extensions.push(
      TableOfContents.configure({
        onUpdate: data => options.onTocChange?.(data),
      }),
      FindAndReplace.configure({ searchDebounceMs: 200 }),
    )
    if (options.zoom)
      extensions.push(MarkdownZoom.configure(options.zoom))
  }
  if (doc || card) {
    extensions.push(
      DocDetails.configure({
        persist: true,
        renderToggleButton: ({ element, isOpen }) => {
          element.setAttribute('aria-label', isOpen ? '收起折叠块' : '展开折叠块')
          element.textContent = isOpen ? '▾' : '▸'
        },
      }),
      DetailsSummary,
      DetailsContent,
    )
  }
  return extensions
}
