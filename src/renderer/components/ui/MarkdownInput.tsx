/**
 * @description Typora 式 Markdown 所见即所得输入（TipTap v3 + @tiptap/markdown）。
 * 输入规则（打字即时转换，语法符就地消失）：`# `→标题、`**xx**`→粗体、`*xx*`/`_xx_`→斜体、
 * `- `/`1. `→列表、`> `→引用、`` ` ``→行内代码、```→代码块。
 * 内容以 markdown 字符串出入（setContent 配 contentType=markdown 进、editor.getMarkdown() 出），
 * 存库契约不变；链接点击拦截转 openExternal，防 webview 原地导航。
 * 渲染排版复用 .md-preview 类。
 * 所有模式支持行内与块级公式；doc=true（整页笔记编辑）追加文字颜色/背景色/高亮/上下标/表格/折叠块；
 * 统一工具栏（格式钮+图钉+目录+查找）两种宿主：未常驻=选中文字浮现浮条，常驻=吸顶随滚动固定条
 * （偏好 localStorage pb:mdToolbarPinned，图钉钮与设置页开关双写，改动对新打开的编辑器生效）；
 * 表格右键浮层做行列增删，公式节点点击后在原位编辑 LaTeX 源码，折叠块带开合按钮（persist 存 open 态），
 * 查找面板自编辑区右上浮条弹出（Mod-f/工具栏钮，零高 sticky 包裹贴顶、钉住时贴工具栏下方；目录开关
 * Mod-Alt-o/工具栏钮，目录本体是调用方渲染的侧边栏，锚点经 onTocChange 上行）。
 * 颜色/sub/sup/details 经 HTML 持久化（md 文件存 <span style>/<sub>/<sup>/<details>，官方序列化器
 * 对无 renderMarkdown 规则的节点丢输出，由 Doc 变体补规则）；公式与表格/高亮落盘为原生 md 语法
 * （$…$/$$…$$/GFM 表格/==…==）；裸 URL 不自动识别为链接（marked 无 linkify），编辑中的 URL 仍由
 * Link autolink 转换；mermaid 围栏渲染为交互图（默认按容器宽度适应，滚轮缩放/拖拽平移/最大化
 * 查看看全图概览），源码经图右上悬浮钮或空块点击进入，编辑态经输入光标移出本块、editor blur
 * 或 Esc 退出。
 */

import type { MdShortcutDiff } from '@renderer/lib/mdShortcuts'
import type {
  AnyExtension,
  JSONContent,
  MarkdownToken,
} from '@tiptap/core'
import type { Level } from '@tiptap/extension-heading'
import type { TableOfContentDataItem } from '@tiptap/extension-table-of-contents'
import type { Editor, ReactNodeViewProps } from '@tiptap/react'
import type { ElementType, Ref } from 'react'
import { mathPlugin } from '@benrbray/prosemirror-math'
import { Button } from '@renderer/components/ui/Button'
import ModalShell, { ModalPresence } from '@renderer/components/ui/ModalShell'
import { cn } from '@renderer/lib/cn'
import { pushEscHandler } from '@renderer/lib/escStack'
import { isImeComposing } from '@renderer/lib/imeGuard'
import { logger } from '@renderer/lib/logger'
import {
  buildMdShortcutExtensions,
  EMPTY_MD_SHORTCUT_DIFF,

  normalizeMdShortcutDiff,
} from '@renderer/lib/mdShortcuts'
import {
  readMdToolbarPinned,
  writeMdToolbarPinned,
} from '@renderer/lib/mdToolbarPref'
import { renderMermaidSvg } from '@renderer/lib/mermaid'
import { useResolvedTheme } from '@renderer/lib/theme'
import { MENU_SEPARATOR_CLS } from '@renderer/styles/menu'
import { OVERLAY_Z } from '@renderer/styles/overlayZ'
import { Extension, InputRule, mergeAttributes, Node } from '@tiptap/core'
import { CodeBlock } from '@tiptap/extension-code-block'
import {
  Details,
  DetailsContent,
  DetailsSummary,
} from '@tiptap/extension-details'
import DragHandle from '@tiptap/extension-drag-handle'
import { FindAndReplace } from '@tiptap/extension-find-and-replace'
import { Highlight } from '@tiptap/extension-highlight'
import Placeholder from '@tiptap/extension-placeholder'
import { Subscript } from '@tiptap/extension-subscript'
import { Superscript } from '@tiptap/extension-superscript'
import { TableKit } from '@tiptap/extension-table'
import {

  TableOfContents,
} from '@tiptap/extension-table-of-contents'
import {
  BackgroundColor,
  Color,
  TextStyle,
} from '@tiptap/extension-text-style'
import { Markdown } from '@tiptap/markdown'
import { Slice } from '@tiptap/pm/model'
import {
  AllSelection,
  NodeSelection,
  Selection,
  TextSelection,
} from '@tiptap/pm/state'
import {

  EditorContent,
  NodeViewContent,
  NodeViewWrapper,
  ReactNodeViewRenderer,
  useEditor,
  useEditorState,
} from '@tiptap/react'
import { BubbleMenu } from '@tiptap/react/menus'
import StarterKit from '@tiptap/starter-kit'
import {
  Baseline,
  Bold,
  Check,
  ChevronDown,
  ChevronUp,
  Code,
  FoldVertical,
  Heading2,
  Heading3,
  Highlighter,
  Italic,
  Link2,
  List,
  ListOrdered,
  ListTree,
  Maximize2,
  MoveHorizontal,
  PaintBucket,
  Pencil,
  Pin,
  PinOff,
  Plus,
  Replace,
  ReplaceAll,
  RotateCcw,
  Scan,
  Search,
  Sigma,
  SquareSigma,
  Strikethrough,
  Subscript as SubscriptIcon,
  Superscript as SuperscriptIcon,
  Table as TableIcon,
  TextQuote,
  Unlink,
  Workflow,
  X,
} from 'lucide-react'
import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { createPortal } from 'react-dom'
import '@benrbray/prosemirror-math/dist/prosemirror-math.css'
import 'katex/dist/katex.min.css'

export interface MarkdownInputHandle {
  /** 聚焦；end=true 时光标置于内容末尾 */
  focus: (end?: boolean) => void
}

function currentMarkdown(editor: Editor): string {
  return editor.getMarkdown()
}

function normalizeInitialMathSelection(editor: Editor): void {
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
 * @description 文字颜色盘（清除走 unsetColor 回到默认）。
 */
const TEXT_COLORS = [
  '#323130',
  '#b02a2a',
  '#c25e00',
  '#98671a',
  '#2e7d32',
  '#1a7f7f',
  '#16608f',
  '#6a4ea3',
  '#8a8f98',
]
/**
 * @description 背景高亮色盘（清除走 unsetBackgroundColor）。
 */
const BG_COLORS = [
  '#fff3bf',
  '#ffe8cc',
  '#ffd6d6',
  '#d3f9d8',
  '#d0ebff',
  '#e5dbff',
  '#f1f3f5',
]

/**
 * @description 标题层级配置（StarterKit heading 与接管版 Heading 扩展共用一份）。
 */
const HEADING_LEVELS: Level[] = [1, 2, 3]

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
 * <details><summary>…</summary>正文</details>（解析侧经 details/summary parseHTML 规则往返）；
 * 正文取自 detailsContent 子节点的块级内容，open 态随 persist 配置进 md 文件。
 */
const DocDetails = Details.extend({
  renderMarkdown: (node, h) => {
    const children = node.content ?? []
    const summary = children.find(c => c.type === 'detailsSummary')
    const content = children.find(c => c.type === 'detailsContent')
    const summaryMd = summary
      ? h.renderChildren(summary)
      : ''
    const bodyMd = content?.content?.length
      ? h.renderChildren(content.content)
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

/**
 * @description 格式栏图标按钮：onMouseDown preventDefault 保住编辑器选区（点击不吞选区、面板内输入不失焦）。
 */
function BubbleButton({
  icon: Icon,
  title,
  active,
  onRun,
}: {
  icon: ElementType
  title: string
  active?: boolean
  onRun: () => void
}) {
  return (
    <button
      type="button"
      title={title}
      aria-label={title}
      onMouseDown={(e) => {
        e.preventDefault()
        onRun()
      }}
      className={
        `flex size-6 cursor-pointer items-center justify-center rounded border-0 bg-transparent p-0 transition-colors ${
          active ? 'bg-hover text-accent' : 'text-muted hover:bg-hover'}`
      }
    >
      <Icon size={14} />
    </button>
  )
}

/**
 * @description 色板圆点：选中态描边；点击应用对应颜色。
 */
function ColorSwatch({
  color,
  title,
  active,
  onPick,
}: {
  color: string
  title: string
  active: boolean
  onPick: () => void
}) {
  return (
    <button
      type="button"
      title={title}
      aria-label={title}
      onMouseDown={(e) => {
        e.preventDefault()
        onPick()
      }}
      className={
        `size-5 cursor-pointer rounded-full border border-hairline p-0 transition-shadow ${
          active ? 'ring-1 ring-accent ring-offset-1' : ''}`
      }
      style={{ backgroundColor: color }}
    />
  )
}

/**
 * @description 工具栏行内联子面板 id：null=主行；link=链接输入；text/bg=对应色板；insert=插入面板。
 */
type ToolbarPanel = null | 'link' | 'text' | 'bg' | 'insert'

/**
 * @description 工具栏行宿主形态：float=选区浮现的 BubbleMenu 外壳；dock=常驻吸顶条外壳。
 */
type ToolbarVariant = 'float' | 'dock'

/**
 * @description ToolbarRow 的宿主状态与回调（float/dock 两形态共用同一行内容）。
 */
interface ToolbarRowProps {
  editor: Editor
  variant: ToolbarVariant
  /** 常驻态（吸顶固定条） */
  pinned: boolean
  onTogglePinned: () => void
  /** 目录侧边栏展开态与开关（调用方持有） */
  tocOpen: boolean
  onToggleToc: () => void
  /** 查找面板展开态与开关（core 持有，面板本体为编辑区右上浮条） */
  findOpen: boolean
  onToggleFind: () => void
}

/**
 * @description 统一工具栏行：行内样式 + 结构块 + 插入面板 + 分隔 + 图钉（常驻切换）+ 目录 + 查找。
 */
/**
 * 链接子面板：URL 输入 + 应用/移除；Esc 关面板回焦编辑器。
 */
function LinkPanel({
  editor,
  hasLink,
  linkUrl,
  setLinkUrl,
  applyLink,
  close,
}: {
  editor: Editor
  hasLink: boolean
  linkUrl: string
  setLinkUrl: (v: string) => void
  applyLink: () => void
  close: () => void
}) {
  return (
    <form
      className="flex items-center gap-1"
      onSubmit={(e) => {
        e.preventDefault()
        applyLink()
      }}
    >
      <input
        value={linkUrl}
        autoFocus
        onChange={e => setLinkUrl(e.target.value)}
        placeholder="输入链接地址…"
        className="h-6 w-52 rounded border border-chipborder bg-panel px-1.5 text-sm text-text outline-none focus:border-accent"
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.preventDefault()
            close()
            editor.commands.focus()
          }
        }}
      />
      <BubbleButton icon={Check} title="应用链接" onRun={applyLink} />
      {hasLink
        ? (
            <BubbleButton
              icon={Unlink}
              title="移除链接"
              onRun={() => {
                editor.chain().focus().extendMarkRange('link').unsetLink().run()
                close()
              }}
            />
          )
        : null}
    </form>
  )
}

/** 文字/背景色板子面板：两态仅清单与链式命令不同。 */
function ColorPanel({
  editor,
  kind,
  current,
  close,
}: {
  editor: Editor
  kind: 'text' | 'bg'
  current: string
  close: () => void
}) {
  const colors = kind === 'text'
    ? TEXT_COLORS
    : BG_COLORS
  return (
    <div className="flex items-center gap-1.5 px-1 py-0.5">
      {colors.map(c => (
        <ColorSwatch
          key={c}
          color={c}
          title={kind === 'text'
            ? `文字颜色 ${c}`
            : `背景色 ${c}`}
          active={current === c}
          onPick={() => {
            if (kind === 'text')
              editor.chain().focus().setColor(c).run()
            else editor.chain().focus().setBackgroundColor(c).run()
            close()
          }}
        />
      ))}
      <span className="mx-0.5 h-4 w-px flex-none bg-hairline" />
      <BubbleButton
        icon={X}
        title="清除颜色"
        onRun={() => {
          if (kind === 'text')
            editor.chain().focus().unsetColor().run()
          else editor.chain().focus().unsetBackgroundColor().run()
          close()
        }}
      />
    </div>
  )
}

/* ===== Mermaid 代码块：渲染替换式 NodeView ===== */

/**
 * @description Mermaid 舞台句柄：宿主按钮驱动的视图动作。
 */
interface MermaidStageHandle {
  /** 重置视图：100% 缩放、顶对齐，窄图水平居中 */
  reset: () => void
  /** 适应视图：按 fitMode 缩放并居中，并恢复随容器尺寸变化自动适应 */
  fit: () => void
}

interface MermaidStageProps {
  /** 渲染好的 mermaid svg 字符串 */
  svg: string
  /** width=按容器宽度缩放（窄图不放大），舞台高度取缩放后图高；contain=整图缩放进容器并居中，舞台尺寸由外部给定 */
  fitMode: 'width' | 'contain'
  /** 容器类名（外框/尺寸） */
  className?: string
  /** 句柄 ref（reset/fit 按钮） */
  ref?: Ref<MermaidStageHandle>
}

/** 缩放倍率钳制范围。 */
const MERMAID_SCALE_MIN = 0.1
const MERMAID_SCALE_MAX = 8

/**
 * @description 读取 mermaid 输出 svg 的原始像素尺寸。
 * @param svg mermaid render 返回的 svg 字符串。
 * @returns 原始宽高；根 svg 标签既无像素 width/height 也无可用 viewBox 时返回 null。
 */
function mermaidSvgSize(svg: string): { w: number, h: number } | null {
  const openTag = /<svg\b[^>]*>/.exec(svg)?.[0]
  if (!openTag)
    return null
  const attrs = new Map<string, string>()
  for (const [, name, value] of openTag.matchAll(/\s([\w:-]+)="([^"]*)"/g))
    attrs.set(name, value)
  const w = Number(attrs.get('width'))
  const h = Number(attrs.get('height'))
  if (w > 0 && h > 0)
    return { w, h }
  const viewBox = (attrs.get('viewBox') ?? '').split(/[\s,]+/).map(Number)
  return viewBox.length === 4 && viewBox[2] > 0 && viewBox[3] > 0
    ? { w: viewBox[2], h: viewBox[3] }
    : null
}

/**
 * @description mermaid 图交互舞台：滚轮以光标为中心缩放（悬停即缩放，拦截文档滚动与浏览器页缩放），
 * 按住拖拽平移；挂载与容器尺寸变化时按 fitMode 适应并居中（小图不放大）。
 * @remarks 变换模型为视口：图层绝对定位于容器左上角，translate+scale 即容器坐标（origin 0 0），缩放锚点算式与之配套；
 * width 模式舞台高度取缩放后图高（transform 不参与布局，不设则容器按原图高撑开），限高由外部 max-height 给定；
 * 用户手动缩放/平移后不再随容器尺寸变化自动适应；React 合成 onWheel 是被动监听，缩放走原生非被动监听以拦住默认行为；
 * 首帧适应在绘制前同步完成，隐藏中挂载（宽度为 0）的舞台经 ResizeObserver 在可见后补做。
 */
function MermaidStage({ svg, fitMode, className, ref }: MermaidStageProps) {
  const boxRef = useRef<HTMLDivElement | null>(null)
  const size = useMemo(() => mermaidSvgSize(svg), [svg])
  const [view, setView] = useState({ scale: 1, x: 0, y: 0 })
  const [dragging, setDragging] = useState(false)
  const dragRef = useRef<{ px: number, py: number } | null>(null)
  // 用户手动缩放/平移过：此后容器尺寸变化不再自动重新适应（fit 按钮清除标记）
  const adjustedRef = useRef(false)
  const applyFit = useCallback(() => {
    const box = boxRef.current
    const cw = box?.clientWidth ?? 0
    const ch = box?.clientHeight ?? 0
    // 宽度为 0（隐藏中或未挂入文档）时不适应当前尺寸，避免缩放到 0；交由 ResizeObserver 在可见后补做
    if (!size || cw <= 0 || (fitMode === 'contain' && ch <= 0))
      return
    // width 模式的舞台高度由缩放结果决定，容器高度不参与计算
    const scale = Math.min(1, cw / size.w, fitMode === 'contain'
      ? ch / size.h
      : Number.POSITIVE_INFINITY)
    adjustedRef.current = false
    setView((v) => {
      const next = {
        scale,
        x: (cw - size.w * scale) / 2,
        y: fitMode === 'contain'
          ? (ch - size.h * scale) / 2
          : 0,
      }
      return v.scale === next.scale && v.x === next.x && v.y === next.y
        ? v
        : next
    })
  }, [fitMode, size])
  useImperativeHandle(ref, () => ({
    reset: () => {
      const cw = boxRef.current?.clientWidth ?? 0
      const ch = boxRef.current?.clientHeight ?? 0
      adjustedRef.current = true
      setView(size
        ? {
            scale: 1,
            x: Math.max(0, (cw - size.w) / 2),
            y: fitMode === 'contain'
              ? Math.max(0, (ch - size.h) / 2)
              : 0,
          }
        : { scale: 1, x: 0, y: 0 })
    },
    fit: applyFit,
  }), [applyFit, fitMode, size])
  // 首帧在绘制前同步适应，不闪现原始尺寸；此后仅当用户未手动调整时随容器尺寸变化重新适应
  useLayoutEffect(() => {
    const box = boxRef.current
    if (!box)
      return
    applyFit()
    const observer = new ResizeObserver(() => {
      if (!adjustedRef.current)
        applyFit()
    })
    observer.observe(box)
    return () => observer.disconnect()
  }, [applyFit])
  useEffect(() => {
    const box = boxRef.current
    if (!box)
      return
    const onWheel = (e: WheelEvent) => {
      e.preventDefault()
      e.stopPropagation()
      adjustedRef.current = true
      const rect = box.getBoundingClientRect()
      const cx = e.clientX - rect.left
      const cy = e.clientY - rect.top
      setView((v) => {
        const scale = Math.min(MERMAID_SCALE_MAX, Math.max(MERMAID_SCALE_MIN, v.scale * Math.exp(-e.deltaY * 0.0015)))
        const k = scale / v.scale
        return { scale, x: cx - (cx - v.x) * k, y: cy - (cy - v.y) * k }
      })
    }
    box.addEventListener('wheel', onWheel, { passive: false })
    return () => box.removeEventListener('wheel', onWheel)
  }, [])
  return (
    <div
      ref={boxRef}
      className={cn(
        'relative overflow-hidden select-none',
        dragging ? 'cursor-grabbing' : 'cursor-grab',
        className,
      )}
      style={
        fitMode === 'width' && size
          ? { height: size.h * view.scale }
          : undefined
      }
      onPointerDown={(e) => {
        if ((e.target as HTMLElement).closest('button'))
          return
        dragRef.current = { px: e.clientX, py: e.clientY }
        setDragging(true)
        e.currentTarget.setPointerCapture(e.pointerId)
      }}
      onPointerMove={(e) => {
        const drag = dragRef.current
        if (!drag)
          return
        adjustedRef.current = true
        setView(v => ({ ...v, x: v.x + e.clientX - drag.px, y: v.y + e.clientY - drag.py }))
        dragRef.current = { px: e.clientX, py: e.clientY }
      }}
      onPointerUp={(e) => {
        dragRef.current = null
        setDragging(false)
        e.currentTarget.releasePointerCapture(e.pointerId)
      }}
      onPointerCancel={() => {
        dragRef.current = null
        setDragging(false)
      }}
    >
      <div
        className="absolute top-0 left-0 origin-top-left [&_svg]:block"
        style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})` }}
        // mermaid 输出经内置 DOMPurify 清洗（securityLevel strict），仅来自本文档源码。
        // eslint-disable-next-line react/dom-no-dangerously-set-innerhtml
        dangerouslySetInnerHTML={{ __html: svg }}
      />
    </div>
  )
}

/** 渲染图悬浮工具条按钮（pointerdown 截停，避免触发舞台拖拽）。 */
function MermaidStageButton({ icon: Icon, title, onRun }: { icon: ElementType, title: string, onRun: () => void }) {
  return (
    <Button
      variant="ghost"
      size="icon-xs"
      title={title}
      aria-label={title}
      onPointerDown={(e) => {
        e.stopPropagation()
        e.preventDefault()
      }}
      onClick={onRun}
    >
      <Icon size={14} />
    </Button>
  )
}

/**
 * @description mermaid 代码块视图：非 mermaid 语言保持默认代码形态；mermaid 默认渲染交互舞台
 * （滚轮缩放、拖拽平移），右上悬浮钮编辑源码/重置视图/适应宽度/最大化查看；点击图不切源码，
 * 空块占位盒点击进源码，输入光标移出本块、编辑器失焦或 Escape 回到渲染；空块与渲染失败保持源码编辑态（失败附错误条）。
 * @remarks contentDOM 所在的 pre 始终挂载于同一位置，渲染态仅以 display:none 隐藏，保证 PM 文档引用稳定；
 * 行内舞台限高，超出部分拖拽查看，全图概览走最大化查看（portal 到 body 的模态，escape contain 祖先）；
 * 舞台随编辑态卸载，回到渲染时视图复位为默认适应。
 */
function MermaidCodeBlockView({
  node,
  editor,
  getPos,
}: ReactNodeViewProps) {
  const source = node.textContent
  const isMermaid = node.attrs.language === 'mermaid'
  const dark = useResolvedTheme() === 'dark'
  // 空块直接进编辑态（插入按钮的空图块即落此态）
  const [editing, setEditing] = useState(() => isMermaid && source.trim() === '')
  const [svg, setSvg] = useState('')
  const [error, setError] = useState('')
  const [maximized, setMaximized] = useState(false)
  const stageRef = useRef<MermaidStageHandle>(null)
  const modalStageRef = useRef<MermaidStageHandle>(null)
  useEffect(() => {
    // 空源码不渲染（占位盒不消费 svg）；错误条在编辑期间保持，直到下次渲染成功才清
    if (!isMermaid || editing || source.trim() === '')
      return
    let stale = false
    renderMermaidSvg(source, dark)
      .then((out) => {
        if (!stale) {
          setSvg(out)
          setError('')
        }
      })
      .catch((e) => {
        if (stale)
          return
        setError(e instanceof Error
          ? e.message
          : String(e))
        setEditing(true)
      })
    return () => {
      stale = true
    }
  }, [isMermaid, editing, source, dark])
  // 进入编辑态后把光标送入源码（此时源码 pre 已随渲染切换显示）
  useEffect(() => {
    if (!editing)
      return
    const pos = getPos()
    if (typeof pos === 'number')
      editor.chain().focus().setTextSelection(pos + 1).run()
  }, [editing, editor, getPos])
  // 编辑态退出：点击编辑器内其他位置=输入光标移出本块（PM 根仍持焦，editor blur 不触发），
  // 点击编辑器外=editor blur；两条路径都监听，Esc 走仲裁栈（一次按键只走栈顶）
  useEffect(() => {
    if (!editing)
      return
    const exit = () => setEditing(false)
    const checkSelection = () => {
      const pos = getPos()
      if (typeof pos !== 'number')
        return
      const { from, to } = editor.state.selection
      if (from < pos || to > pos + node.nodeSize)
        exit()
    }
    editor.on('blur', exit)
    editor.on('selectionUpdate', checkSelection)
    const unlistenEsc = pushEscHandler(exit)
    return () => {
      editor.off('blur', exit)
      editor.off('selectionUpdate', checkSelection)
      unlistenEsc()
    }
  }, [editing, editor, getPos, node])

  const language = String(node.attrs.language ?? '')
  return (
    <NodeViewWrapper as="div">
      {error && (
        <div className="my-0.75 rounded border border-danger/40 bg-danger/10 px-2 py-1 font-mono text-xs whitespace-pre-wrap text-danger">
          {error}
        </div>
      )}
      {isMermaid && !editing && (
        source.trim() === ''
          ? (
              <div
                className="my-0.75 cursor-pointer rounded border border-dashed border-hairline bg-chipbg px-2 py-3 text-center text-xs text-faint"
                title="点击编辑 Mermaid 源码"
                onClick={() => setEditing(true)}
              >
                空 Mermaid 图——点击输入源码
              </div>
            )
          : (
              <div className="group/mermaid relative my-0.75">
                {svg
                  ? (
                      <MermaidStage
                        ref={stageRef}
                        svg={svg}
                        fitMode="width"
                        className="max-h-[60vh] rounded border border-hairline bg-chipbg"
                      />
                    )
                  : (
                      <div className="rounded border border-hairline bg-chipbg py-3 text-center text-xs text-faint">渲染中…</div>
                    )}
                {svg && (
                  <div className="absolute inset-e-1 top-1 z-10 flex gap-0.5 rounded border border-hairline bg-panel/90 p-0.5 opacity-0 shadow-pb-float transition-opacity group-focus-within/mermaid:opacity-100 group-hover/mermaid:opacity-100">
                    <MermaidStageButton icon={Pencil} title="编辑源码" onRun={() => setEditing(true)} />
                    <MermaidStageButton icon={RotateCcw} title="重置视图" onRun={() => stageRef.current?.reset()} />
                    <MermaidStageButton icon={MoveHorizontal} title="适应宽度" onRun={() => stageRef.current?.fit()} />
                    <MermaidStageButton icon={Maximize2} title="最大化查看" onRun={() => setMaximized(true)} />
                  </div>
                )}
              </div>
            )
      )}
      <pre
        className={cn(!editing && isMermaid && 'hidden')}
        data-language={language || undefined}
      >
        <NodeViewContent<'code'>
          as="code"
          className={language
            ? `language-${language}`
            : undefined}
        />
      </pre>
      <ModalPresence>
        {maximized
          && svg
          && createPortal(
            <ModalShell
              z={OVERLAY_Z.modal}
              onDismiss={() => setMaximized(false)}
              dismissOnBackdrop
              escClose
              ariaLabel="Mermaid 图最大化查看"
              panelClassName="flex h-[85vh] w-[60rem] max-w-[92vw] flex-col overflow-hidden"
            >
              <div className="flex items-center gap-1 border-b border-hairline px-2 py-1">
                <span className="min-w-0 flex-1 truncate text-xs text-faint">Mermaid 图</span>
                <Button variant="ghost" size="icon-xs" title="重置视图" aria-label="重置视图" onClick={() => modalStageRef.current?.reset()}>
                  <RotateCcw />
                </Button>
                <Button variant="ghost" size="icon-xs" title="适应视图" aria-label="适应视图" onClick={() => modalStageRef.current?.fit()}>
                  <Scan />
                </Button>
                <Button variant="ghost" size="icon-xs" title="关闭" aria-label="关闭" onClick={() => setMaximized(false)}>
                  <X />
                </Button>
              </div>
              <MermaidStage ref={modalStageRef} svg={svg} fitMode="contain" className="min-h-0 flex-1" />
            </ModalShell>,
            document.body,
          )}
      </ModalPresence>
    </NodeViewWrapper>
  )
}

/**
 * @description codeBlock 接管版：mermaid 语言块走渲染图 NodeView，其余能力（围栏输入规则/键位/markdown 往返）与官方一致。
 */
const MermaidCodeBlock = CodeBlock.extend({
  addNodeView() {
    return ReactNodeViewRenderer(MermaidCodeBlockView)
  },
})

/** 插入子面板：表格/折叠块/行内公式/块级公式/Mermaid 图（同构按钮，仅载荷不同）。 */
function InsertPanel({ editor, close }: { editor: Editor, close: () => void }) {
  const insert = (content: Record<string, unknown>) => {
    editor.chain().focus().insertContent(content).run()
    close()
  }
  const insertMath = (type: 'math_inline' | 'math_display') => {
    editor.chain().focus().run()
    insertEmptyMath(editor, type)
    close()
  }
  // 插入空 mermaid 块并把光标送入源码（NodeView 空块默认进编辑态）
  const insertMermaid = () => {
    editor.chain().focus().insertContent({
      type: 'codeBlock',
      attrs: { language: 'mermaid' },
    }).run()
    // insertContent 后选区紧随新块，nodeBefore 即刚插入的 codeBlock
    const inserted = editor.state.selection.$from.nodeBefore
    if (inserted?.type.name === 'codeBlock' && inserted.attrs.language === 'mermaid')
      editor.chain().focus().setTextSelection(editor.state.selection.from - inserted.nodeSize + 1).run()
    close()
  }
  return (
    <div className="flex items-center gap-0.5 px-1 py-0.5">
      <BubbleButton
        icon={TableIcon}
        title="插入表格（3×3 含表头行）"
        onRun={() => {
          editor.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()
          close()
        }}
      />
      <BubbleButton
        icon={FoldVertical}
        title="插入折叠块"
        onRun={() =>
          insert({
            type: 'details',
            content: [
              {
                type: 'detailsSummary',
                content: [
                  { type: 'text', text: '摘要' },
                ],
              },
              {
                type: 'detailsContent',
                content: [
                  { type: 'paragraph' },
                ],
              },
            ],
          })}
      />
      <BubbleButton
        icon={Sigma}
        title="插入行内公式"
        onRun={() => insertMath('math_inline')}
      />
      <BubbleButton
        icon={SquareSigma}
        title="插入块级公式"
        onRun={() => insertMath('math_display')}
      />
      <BubbleButton
        icon={Workflow}
        title="插入 Mermaid 图"
        onRun={insertMermaid}
      />
    </div>
  )
}

function ToolbarRow({
  editor,
  variant,
  pinned,
  onTogglePinned,
  tocOpen,
  onToggleToc,
  findOpen,
  onToggleFind,
}: ToolbarRowProps) {
  // 浮条内联子面板：null=主行；link=链接输入；text/bg=对应色板；insert=插入面板
  const [panel, setPanel] = useState<ToolbarPanel>(null)
  const [linkUrl, setLinkUrl] = useState('')
  // v3 useEditor 默认不随事务重渲染：激活态/当前颜色经 useEditorState 订阅（深比较去抖）
  const s = useEditorState({
    editor,
    selector: ({ editor: e }) => ({
      bold: e.isActive('bold'),
      italic: e.isActive('italic'),
      strike: e.isActive('strike'),
      code: e.isActive('code'),
      highlight: e.isActive('highlight'),
      subscript: e.isActive('subscript'),
      superscript: e.isActive('superscript'),
      link: e.isActive('link'),
      h2: e.isActive('heading', { level: 2 }),
      h3: e.isActive('heading', { level: 3 }),
      quote: e.isActive('blockquote'),
      ul: e.isActive('bulletList'),
      ol: e.isActive('orderedList'),
      color: String(e.getAttributes('textStyle').color ?? ''),
      bgColor: String(e.getAttributes('textStyle').backgroundColor ?? ''),
    }),
  })
  const startLink = () => {
    setLinkUrl(s.link
      ? String(editor.getAttributes('link').href ?? '')
      : '')
    setPanel('link')
  }
  const closePanel = () => setPanel(null)
  const applyLink = () => {
    const url = linkUrl.trim()
    if (url) {
      editor
        .chain()
        .focus()
        .extendMarkRange('link')
        .setLink({ href: url })
        .run()
    }
    else {
      editor.chain().focus().extendMarkRange('link').unsetLink().run()
    }
    setPanel(null)
  }
  // dock 形态高度由宿主锁定（h-10，与目录头部对齐）；子面板绝对定位下拉，不撑高横条
  const boxCls
    = variant === 'dock'
      ? 'relative h-full'
      : 'rounded-md border border-panel-border bg-panel shadow-pb-float'
  const mainRowCls
    = variant === 'dock'
      ? 'flex h-full items-center gap-0.5 px-1'
      : 'flex items-center gap-0.5 p-1'
  const panelRowCls
    = variant === 'dock'
      ? 'absolute left-0 right-0 top-full z-10 flex items-center justify-center gap-0.5 rounded-b-md border border-t-0 border-hairline bg-panel p-1 shadow-pb-float'
      : 'flex items-center gap-0.5 border-t border-hairline p-1'
  return (
    <div className={cn('flex flex-col', boxCls)}>
      {/* 主行：始终可见；子面板钮再点收起 */}
      <div className={mainRowCls}>
        <BubbleButton
          icon={Bold}
          title="粗体"
          active={s.bold}
          onRun={() => editor.chain().focus().toggleBold().run()}
        />
        <BubbleButton
          icon={Italic}
          title="斜体"
          active={s.italic}
          onRun={() => editor.chain().focus().toggleItalic().run()}
        />
        <BubbleButton
          icon={Strikethrough}
          title="删除线"
          active={s.strike}
          onRun={() => editor.chain().focus().toggleStrike().run()}
        />
        <BubbleButton
          icon={Code}
          title="行内代码"
          active={s.code}
          onRun={() => editor.chain().focus().toggleCode().run()}
        />
        <BubbleButton
          icon={Highlighter}
          title="高亮"
          active={s.highlight}
          onRun={() => editor.chain().focus().toggleHighlight().run()}
        />
        <BubbleButton
          icon={SubscriptIcon}
          title="下标"
          active={s.subscript}
          onRun={() => editor.chain().focus().toggleSubscript().run()}
        />
        <BubbleButton
          icon={SuperscriptIcon}
          title="上标"
          active={s.superscript}
          onRun={() => editor.chain().focus().toggleSuperscript().run()}
        />
        <BubbleButton
          icon={Link2}
          title="链接"
          active={s.link || panel === 'link'}
          onRun={() => {
            if (panel === 'link')
              setPanel(null)
            else startLink()
          }}
        />
        <span className="mx-0.5 h-4 w-px flex-none bg-hairline" />
        <BubbleButton
          icon={Baseline}
          title="文字颜色"
          active={!!s.color}
          onRun={() => setPanel(p => (p === 'text'
            ? null
            : 'text'))}
        />
        <BubbleButton
          icon={PaintBucket}
          title="背景色"
          active={!!s.bgColor}
          onRun={() => setPanel(p => (p === 'bg'
            ? null
            : 'bg'))}
        />
        <span className="mx-0.5 h-4 w-px flex-none bg-hairline" />
        <BubbleButton
          icon={Heading2}
          title="二级标题"
          active={s.h2}
          onRun={() => editor.chain().focus().toggleHeading({ level: 2 }).run()}
        />
        <BubbleButton
          icon={Heading3}
          title="三级标题"
          active={s.h3}
          onRun={() => editor.chain().focus().toggleHeading({ level: 3 }).run()}
        />
        <BubbleButton
          icon={TextQuote}
          title="引用"
          active={s.quote}
          onRun={() => editor.chain().focus().toggleBlockquote().run()}
        />
        <BubbleButton
          icon={List}
          title="无序列表"
          active={s.ul}
          onRun={() => editor.chain().focus().toggleBulletList().run()}
        />
        <BubbleButton
          icon={ListOrdered}
          title="有序列表"
          active={s.ol}
          onRun={() => editor.chain().focus().toggleOrderedList().run()}
        />
        <span className="mx-0.5 h-4 w-px flex-none bg-hairline" />
        <BubbleButton
          icon={Plus}
          title="插入"
          active={panel === 'insert'}
          onRun={() => setPanel(p => (p === 'insert'
            ? null
            : 'insert'))}
        />
        <span className="mx-0.5 h-4 w-px flex-none bg-hairline" />
        <BubbleButton
          icon={pinned ? PinOff : Pin}
          title={
            pinned ? '取消常驻（回到选区浮现）' : '常驻（固定在编辑区顶部）'
          }
          active={pinned}
          onRun={onTogglePinned}
        />
        <BubbleButton
          icon={ListTree}
          title="目录"
          active={tocOpen}
          onRun={onToggleToc}
        />
        <BubbleButton
          icon={Search}
          title="查找替换"
          active={findOpen}
          onRun={onToggleFind}
        />
      </div>
      {/* 子面板第二行：展开在主行下方（dock 形态为下拉浮层），再点对应主行钮收起 */}
      {panel !== null
        ? (
            <div className={panelRowCls}>
              {panel === 'link'
                ? (
                    <LinkPanel
                      editor={editor}
                      hasLink={s.link}
                      linkUrl={linkUrl}
                      setLinkUrl={setLinkUrl}
                      applyLink={applyLink}
                      close={closePanel}
                    />
                  )
                : panel === 'text' || panel === 'bg'
                  ? (
                      <ColorPanel
                        editor={editor}
                        kind={panel}
                        current={panel === 'text'
                          ? s.color
                          : s.bgColor}
                        close={closePanel}
                      />
                    )
                  : (
                      <InsertPanel editor={editor} close={closePanel} />
                    )}
            </div>
          )
        : null}
    </div>
  )
}

/**
 * @description 选区浮现的工具栏外壳（未常驻形态）：选中文字时弹出统一工具栏行。
 */
function FloatingToolbar(props: Omit<ToolbarRowProps, 'variant'>) {
  return (
    <BubbleMenu editor={props.editor} options={{ placement: 'top', offset: 8 }}>
      <ToolbarRow {...props} variant="float" />
    </BubbleMenu>
  )
}

/**
 * @description 查找替换面板（编辑区右上浮条）：搜索词/替换词/大小写在面板内自治；入口在工具栏行（目录/查找钮），关闭清搜索并回焦编辑器。
 */
function FindPanel({
  editor,
  onClose,
}: {
  editor: Editor
  onClose: () => void
}) {
  const [term, setTerm] = useState('')
  const [replace, setReplace] = useState('')
  const [caseSensitive, setCaseSensitive] = useState(false)
  // 搜索结果计数与当前项（storage 随防抖后的搜索事务更新，经 useEditorState 订阅）
  const fr = useEditorState({
    editor,
    selector: ({ editor: e }) => {
      const st = e.storage.findAndReplace
      return { total: st.results.length, current: st.currentIndex }
    },
  })
  const closeFind = () => {
    editor.commands.clearSearch()
    onClose()
    editor.commands.focus()
  }
  return (
    <div className="w-80 rounded-md border border-panel-border bg-panel p-2 shadow-pb-float">
      <div className="flex items-center gap-1">
        <input
          value={term}
          autoFocus
          onChange={(e) => {
            setTerm(e.target.value)
            editor.commands.setSearchTerm(e.target.value)
          }}
          placeholder="查找…"
          className="h-7 min-w-0 flex-1 rounded border border-chipborder bg-panel px-1.5 text-base text-text outline-none focus:border-accent"
          onKeyDown={(e) => {
            if (isImeComposing(e))
              return
            if (e.key === 'Enter') {
              e.preventDefault()
              editor.commands.goToNextResult()
            }
            else if (e.key === 'Escape') {
              e.preventDefault()
              closeFind()
            }
          }}
        />
        <span className="flex-none text-sm text-faint tabular-nums">
          {fr.current === null
            ? 0
            : fr.current + 1}
          /
          {fr.total}
        </span>
        <BubbleButton
          icon={ChevronUp}
          title="上一个"
          onRun={() => editor.commands.goToPreviousResult()}
        />
        <BubbleButton
          icon={ChevronDown}
          title="下一个"
          onRun={() => editor.commands.goToNextResult()}
        />
        <BubbleButton icon={X} title="关闭（Esc）" onRun={closeFind} />
      </div>
      <div className="mt-1.5 flex items-center gap-1">
        <input
          value={replace}
          onChange={(e) => {
            setReplace(e.target.value)
            editor.commands.setReplaceTerm(e.target.value)
          }}
          placeholder="替换为…"
          className="h-7 min-w-0 flex-1 rounded border border-chipborder bg-panel px-1.5 text-base text-text outline-none focus:border-accent"
        />
        <BubbleButton
          icon={Replace}
          title="替换当前"
          onRun={() => editor.commands.replace()}
        />
        <BubbleButton
          icon={ReplaceAll}
          title="全部替换"
          onRun={() => editor.commands.replaceAll()}
        />
      </div>
      <div className="mt-1.5 flex items-center gap-1">
        <button
          type="button"
          title="区分大小写"
          aria-label="区分大小写"
          onMouseDown={(e) => {
            e.preventDefault()
            const next = !caseSensitive
            setCaseSensitive(next)
            editor.commands.setCaseSensitive(next)
          }}
          className={
            `h-6 cursor-pointer rounded border-0 bg-transparent px-1.5 text-sm transition-colors ${
              caseSensitive
                ? 'bg-hover text-accent'
                : 'text-muted hover:bg-hover'}`
          }
        >
          Aa
        </button>
      </div>
    </div>
  )
}

/**
 * @description 行内公式节点：以 text* 保存源码，Markdown 定界符为 $…$ 或 \(…\)，delimiter 记录写入定界符用于序列化还原。
 */
const MathInline = Node.create({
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
            || $from.marks().some(mark => mark.type.name === 'code')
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
            || $from.marks().some(mark => mark.type.name === 'code')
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
const MathDisplay = Node.create({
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
            || $from.marks().some(mark => mark.type.name === 'code')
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
            || $from.marks().some(mark => mark.type.name === 'code')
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
const ProseMirrorMath = Extension.create({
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

function insertEmptyMath(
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

/**
 * @description 表格右键浮层的落点状态（视口坐标）。
 */
interface TableMenuState {
  x: number
  y: number
}

/**
 * @description 表格右键浮层单项：mousedown preventDefault 保住编辑器选区。
 */
function TableMenuItem({ label, onRun }: { label: string, onRun: () => void }) {
  return (
    <button
      type="button"
      onMouseDown={(e) => {
        e.preventDefault()
        onRun()
      }}
      className="flex h-7 w-full cursor-pointer items-center rounded border-0 bg-transparent px-2 text-left text-base text-text transition-colors hover:bg-hover"
    >
      {label}
    </button>
  )
}

/**
 * @description 表格右键浮层：行列增删/表头切换/删表，命令作用于右键落点所在单元格；外部点击与 Esc 关闭（不落回编辑器）。
 */
function TableContextMenu({
  editor,
  pos,
  onClose,
}: {
  editor: Editor
  pos: TableMenuState
  onClose: () => void
}) {
  const ref = useRef<HTMLDivElement | null>(null)
  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (ref.current?.contains(e.target as globalThis.Node))
        return
      onClose()
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape')
        return
      e.preventDefault()
      // 捕获阶段截停，Esc 只关浮层，不落到编辑器的「还原内容」键位
      e.stopPropagation()
      onClose()
    }
    window.addEventListener('mousedown', onDown, true)
    window.addEventListener('keydown', onKey, true)
    return () => {
      window.removeEventListener('mousedown', onDown, true)
      window.removeEventListener('keydown', onKey, true)
    }
  }, [onClose])
  const run = (fn: () => unknown) => {
    fn()
    onClose()
  }
  const left = Math.max(8, Math.min(pos.x, window.innerWidth - 176))
  const top = Math.max(8, Math.min(pos.y, window.innerHeight - 320))
  return (
    <div
      ref={ref}
      className="fixed z-40 w-40 rounded-md border border-panel-border bg-panel p-1 shadow-pb-float"
      style={{ left, top }}
    >
      <TableMenuItem
        label="上方插入行"
        onRun={() => run(() => editor.chain().focus().addRowBefore().run())}
      />
      <TableMenuItem
        label="下方插入行"
        onRun={() => run(() => editor.chain().focus().addRowAfter().run())}
      />
      <TableMenuItem
        label="左侧插入列"
        onRun={() => run(() => editor.chain().focus().addColumnBefore().run())}
      />
      <TableMenuItem
        label="右侧插入列"
        onRun={() => run(() => editor.chain().focus().addColumnAfter().run())}
      />
      <div className={MENU_SEPARATOR_CLS} />
      <TableMenuItem
        label="切换表头行"
        onRun={() => run(() => editor.chain().focus().toggleHeaderRow().run())}
      />
      <TableMenuItem
        label="切换表头列"
        onRun={() =>
          run(() => editor.chain().focus().toggleHeaderColumn().run())}
      />
      <div className={MENU_SEPARATOR_CLS} />
      <TableMenuItem
        label="删除行"
        onRun={() => run(() => editor.chain().focus().deleteRow().run())}
      />
      <TableMenuItem
        label="删除列"
        onRun={() => run(() => editor.chain().focus().deleteColumn().run())}
      />
      <TableMenuItem
        label="删除表格"
        onRun={() => run(() => editor.chain().focus().deleteTable().run())}
      />
    </div>
  )
}

interface Props {
  /** markdown 源（外部持有；编辑器未聚焦时跟随外部变更同步） */
  value: string
  /** 图片附件解析所用论文 id（阅读窗打开论文附件时传入） */
  paperId?: string
  placeholder?: string
  /** 挂载后自动聚焦并置光标于末尾 */
  autoFocus?: boolean
  /** 内容变化（实时，markdown 字符串） */
  onChange?: (md: string) => void
  /** 失焦（带最终内容） */
  onBlur?: (md: string) => void
  /** 容器类名（外框样式，如边框/圆角） */
  className?: string
  /** 追加到 ProseMirror 根元素的内层类名（如内边距）——放在根上，点击 padding 也能就近定位光标 */
  contentClassName?: string
  // 初始选区命中块级公式时保持排版态，点击公式仍进入源码编辑。
  avoidInitialMathSourceEdit?: boolean
  /** Esc 还原为外部 value 并失焦（默认开启）；宿主自管 Esc 关闭语义（如弹窗）时传 false 放行按键 */
  escRevert?: boolean
  /** 整页文档编辑模式（笔记）：格式栏（行内样式/颜色/高亮/上下标/插入面板）+ 表格右键浮层 + 查找替换；非 md 原生结构以 HTML 持久化 */
  doc?: boolean
  /** 目录侧边栏展开态（按钮簇的目录开关是外控按钮，本体由调用方渲染） */
  tocOpen?: boolean
  /** 目录侧边栏开关（doc 模式传入） */
  onToggleToc?: () => void
  /** 目录锚点上行（TOC 扩展 onUpdate 推送，随文档变化持续触发） */
  onTocChange?: (toc: TableOfContentDataItem[]) => void
  /** 编辑器实例控制句柄 */
  ref?: Ref<MarkdownInputHandle>
}

/**
 * @description md 编辑器本体：以最终键位 diff 一次性创建（MarkdownInput 读完配置后才挂载本组件）。
 */
function MarkdownInputCore({
  value,
  paperId,
  placeholder,
  autoFocus,
  onChange,
  onBlur,
  className,
  contentClassName,
  avoidInitialMathSourceEdit,
  escRevert,
  doc,
  tocOpen,
  onToggleToc,
  onTocChange,
  mdDiff,
  ref,
}: Props & { mdDiff: MdShortcutDiff }) {
  const focusedRef = useRef(false)
  const markdownExtensions = useMemo(() => createMarkdownExtensions(paperId), [paperId])
  const dragHandleExtension = useMemo(
    () =>
      DragHandle.configure({
        render: () => {
          const element = document.createElement('div')
          element.className = 'md-note-drag-handle'
          element.setAttribute('aria-label', '拖动块')
          element.textContent = '⠿'
          return element
        },
        nested: true,
      }),
    [],
  )
  // 格式栏常驻态：挂载时读偏好，图钉钮与设置页开关双写 localStorage（改动对新打开的编辑器生效）
  const [pinned, setPinned] = useState(readMdToolbarPinned)
  const togglePinned = () => {
    const next = !pinned
    setPinned(next)
    writeMdToolbarPinned(next)
  }
  // 查找面板开关（工具栏查找钮与查找快捷键共用；关闭清搜索并回焦编辑器）
  const [findOpen, setFindOpen] = useState(false)
  const [tableMenu, setTableMenu] = useState<TableMenuState | null>(null)
  /**
   * 每渲染同步的「最新闭包/开态」集合：编辑器创建时绑定的扩展闭包统一经此读现值——
   *  新增绑定项只需在集合里登记一项（漏登即陈旧闭包 bug）；卸载置空防误触。
   */
  const latestRef = useRef<{
    onTocChange: typeof onTocChange
    findOpen: boolean
    toggleFind: (() => void) | null
    onTocToggle: () => void
    tableMenuOpen: boolean
  }>({
    onTocChange,
    findOpen: false,
    toggleFind: null,
    onTocToggle: () => {},
    tableMenuOpen: false,
  })
  latestRef.current.onTocChange = onTocChange
  latestRef.current.findOpen = findOpen
  latestRef.current.onTocToggle = () => onToggleToc?.()
  latestRef.current.tableMenuOpen = tableMenu !== null
  useEffect(() => {
    const latest = latestRef.current
    return () => {
      latest.toggleFind = null
    }
  }, [])
  // 键位装配：mdDiff 在本组件生命周期内不变，扩展实例随之稳定
  const mdShortcuts = useMemo(
    () =>
      buildMdShortcutExtensions(mdDiff, {
        onFindToggle: doc
          ? () => {
              latestRef.current.toggleFind?.()
            }
          : undefined,
        headingLevels: HEADING_LEVELS,
        doc,
        docVariants: DOC_MD_VARIANTS,
        onTocToggle: doc
          ? () => {
              latestRef.current.onTocToggle()
            }
          : undefined,
      }),
    [mdDiff, doc],
  )
  const editor = useEditor({
    extensions: [
      StarterKit.configure({
        heading: { levels: HEADING_LEVELS },
        link: { openOnClick: false, autolink: true },
        // 代码块由 MermaidCodeBlock 接管（mermaid 语言块渲染图，其余行为一致）
        codeBlock: false,
        ...mdShortcuts.starterKitDisable,
      }),
      ...markdownExtensions,
      ...mdShortcuts.extensions,
      Placeholder.configure({ placeholder: placeholder || '' }),
      // 内容按 markdown 字符串解析；breaks 让单独换行落成硬换行（markedOptions 即 marked.setOptions）
      Markdown.configure({
        markedOptions: { breaks: true },
      }),
      MathInline,
      MathDisplay,
      ProseMirrorMath,
      MermaidCodeBlock,
      ...(doc
        ? [
            dragHandleExtension,
            DocTextStyle,
            Color,
            BackgroundColor,
            // 高亮/上下标由 mdShortcuts 的 standalone owner 装配（DOC_MD_VARIANTS 携带序列化规则），此处不重复挂
            TableOfContents.configure({
              onUpdate: data => latestRef.current.onTocChange?.(data),
            }),
            FindAndReplace.configure({ searchDebounceMs: 200 }),
            TableKit,
            DocDetails.configure({
              persist: true,
              renderToggleButton: ({ element, isOpen }) => {
                element.setAttribute(
                  'aria-label',
                  isOpen ? '收起折叠块' : '展开折叠块',
                )
                element.textContent = isOpen ? '▾' : '▸'
              },
            }),
            DetailsSummary,
            DetailsContent,
          ]
        : []),
    ],
    content: value || '',
    contentType: 'markdown',
    onMount: ({ editor }) => {
      if (avoidInitialMathSourceEdit)
        normalizeInitialMathSelection(editor)
    },
    editorProps: {
      attributes: {
        class: `md-preview outline-none ${contentClassName ?? ''}`,
        spellcheck: 'false',
      },
      handlePaste: (view, event) => {
        const text = event.clipboardData?.getData('text/plain') ?? ''
        const markdown = editor?.markdown
        if (
          !markdown
          || (!text.includes('$') && !text.includes('\\(') && !text.includes('\\['))
        ) {
          return false
        }

        try {
          const pastedDoc = view.state.schema.nodeFromJSON(
            markdown.parse(text),
          )
          let hasMath = false
          pastedDoc.descendants((node) => {
            if (
              node.type.name === 'math_inline'
              || node.type.name === 'math_display'
            ) {
              hasMath = true
            }
          })
          if (!hasMath)
            return false

          view.dispatch(
            view.state.tr
              .replaceSelection(Slice.maxOpen(pastedDoc.content))
              .scrollIntoView(),
          )
          return true
        }
        catch (error) {
          logger().warn(
            '解析粘贴的 Markdown 失败:',
            error instanceof Error
              ? error.message
              : String(error),
          )
          return false
        }
      },
      handleDOMEvents: {
        focus: () => {
          focusedRef.current = true
          return false
        },
        blur: () => {
          focusedRef.current = false
          return false
        },
        click: (view, event) => {
          const anchor = (event.target as HTMLElement | null)?.closest?.('a')
          if (!anchor)
            return false
          event.preventDefault()
          const href = anchor.getAttribute('href')
          if (href?.startsWith('#fn-')) {
            const target = view.dom.querySelector<HTMLElement>(`#${href.slice(1)}`)
            target?.scrollIntoView({ behavior: 'smooth', block: 'center' })
            return true
          }
          if (href)
            void window.api.openExternal(href)
          return true
        },
        // 仅表格内右键接管：光标落到落点单元格供行/列命令定位，其余区域交还系统右键菜单
        contextmenu: (view, event) => {
          const found = view.posAtCoords({
            left: event.clientX,
            top: event.clientY,
          })
          if (!found || found.pos < 0)
            return false
          const $pos = view.state.doc.resolve(found.pos)
          let inTable = false
          for (let d = $pos.depth; d > 0; d -= 1) {
            if ($pos.node(d).type.name === 'table') {
              inTable = true
              break
            }
          }
          if (!inTable)
            return false
          event.preventDefault()
          view.dispatch(view.state.tr.setSelection(TextSelection.near($pos)))
          setTableMenu({ x: event.clientX, y: event.clientY })
          return true
        },
      },
      handleClick: (view, _pos, event) => {
        // 点击编辑器根元素本身（块间空隙 / 内容下方）：光标就近落到最近文本位置，
        // 而不是「无处落点」。外部（卡片空白处）的点击由调用方决定聚焦策略。
        if (event.target !== view.dom)
          return false
        const found = view.posAtCoords({
          left: event.clientX,
          top: event.clientY,
        })
        if (!found || found.pos < 0)
          return false
        const $pos = view.state.doc.resolve(found.pos)
        view.dispatch(view.state.tr.setSelection(TextSelection.near($pos, 1)))
        return true
      },
      handleKeyDown: (view, event) => {
        if (event.key !== 'Escape')
          return false
        // Esc 优先关浮层（右键菜单经 window 捕获截停自关，走不到这里）；随后还原为外部持有的 value（未保存的输入丢弃）并失焦
        if (latestRef.current.tableMenuOpen) {
          setTableMenu(null)
          return true
        }
        // escRevert=false 时 Esc 不消费不还原，交宿主按关闭语义处理
        if (escRevert === false)
          return false
        editor?.commands.setContent(value || '', { contentType: 'markdown' })
        if (editor && avoidInitialMathSourceEdit)
          normalizeInitialMathSelection(editor)
        editor?.commands.blur()
        return true
      },
    },
    onUpdate: ({ editor }) => onChange?.(currentMarkdown(editor)),
    onBlur: ({ editor }) => onBlur?.(currentMarkdown(editor)),
  })
  // editor 定义后同步 toggleFind 闭包(使用 editor 命令;早于任何交互执行)
  latestRef.current.toggleFind = () => {
    if (latestRef.current.findOpen) {
      setFindOpen(false)
      editor?.commands.clearSearch()
      editor?.commands.focus()
    }
    else {
      setFindOpen(true)
    }
  }

  useImperativeHandle(
    ref,
    () => ({
      focus: (end?: boolean) => {
        editor?.commands.focus(end ? 'end' : undefined)
      },
    }),
    [editor],
  )

  // 挂载后自动聚焦（Typora 式：新建即写）
  useEffect(() => {
    if (editor && autoFocus)
      editor.commands.focus('end')
    // eslint-disable-next-line react/exhaustive-deps
  }, [editor])

  // 外部 value 变更时同步进编辑器（聚焦中不覆盖，避免打断输入）
  useEffect(() => {
    if (!editor)
      return
    if (focusedRef.current)
      return
    const current = currentMarkdown(editor)
    const next = value || ''
    // 空文档序列化可能产出空白串，按 trim 后比较
    if (current.trim() === next.trim())
      return
    editor.commands.setContent(next, { contentType: 'markdown' })
    if (avoidInitialMathSourceEdit)
      normalizeInitialMathSelection(editor)
  }, [value, editor, avoidInitialMathSourceEdit])

  return (
    <>
      {/* 常驻工具栏：吸顶随滚动，h-10 与目录头部同高保持横线对齐（选字浮条在常驻态停用） */}
      {doc && editor && pinned
        ? (
            <div className="sticky top-0 z-20 h-10 border-b border-hairline bg-panel">
              <div className="mx-auto flex size-full max-w-215 items-center justify-center px-14">
                <ToolbarRow
                  editor={editor}
                  variant="dock"
                  pinned={pinned}
                  onTogglePinned={togglePinned}
                  tocOpen={!!tocOpen}
                  onToggleToc={onToggleToc ?? (() => {})}
                  findOpen={findOpen}
                  onToggleFind={() => latestRef.current.toggleFind?.()}
                />
              </div>
            </div>
          )
        : null}
      {/* 查找替换浮条：零高 sticky 包裹层（贴顶跟随、不占流不推正文），钉住时贴工具栏下方；须在正文之前才始终吸顶 */}
      {doc && editor && findOpen
        ? (
            <div className={cn('sticky z-30 h-0', pinned ? 'top-10' : 'top-0')}>
              <div className="mx-auto flex w-full max-w-215 justify-end px-14 pt-2">
                <FindPanel editor={editor} onClose={() => setFindOpen(false)} />
              </div>
            </div>
          )
        : null}
      <EditorContent editor={editor} className={className} />
      {doc && editor && !pinned
        ? (
            <FloatingToolbar
              editor={editor}
              pinned={pinned}
              onTogglePinned={togglePinned}
              tocOpen={!!tocOpen}
              onToggleToc={onToggleToc ?? (() => {})}
              findOpen={findOpen}
              onToggleFind={() => latestRef.current.toggleFind?.()}
            />
          )
        : null}
      {tableMenu
        ? (
            <TableContextMenu
              editor={editor}
              pos={tableMenu}
              onClose={() => setTableMenu(null)}
            />
          )
        : null}
    </>
  )
}

/**
 * @description md 编辑器入口：先读键位配置再挂载本体——编辑器只按最终键位创建一次；useEditor 传 deps 会走销毁重建分支且不再刷新 options 闭包，故不做挂载后重建。
 */
function MarkdownInput(props: Props) {
  const [mdDiff, setMdDiff] = useState<MdShortcutDiff | null>(null)
  useEffect(() => {
    let cancelled = false
    void window.api
      .getConfig()
      .then((s) => {
        if (cancelled)
          return
        setMdDiff(normalizeMdShortcutDiff(s?.mdShortcuts))
      })
      .catch((e) => {
        logger().error(
          '[md-shortcuts] 读取配置失败，按默认键位',
          e instanceof Error
            ? e.stack
            : String(e),
        )
        if (!cancelled)
          setMdDiff(EMPTY_MD_SHORTCUT_DIFF)
      })
    return () => {
      cancelled = true
    }
  }, [])
  if (mdDiff === null)
    return null
  return <MarkdownInputCore {...props} mdDiff={mdDiff} />
}

export default MarkdownInput

/* ===== Markdown 图片与脚注扩展工厂（原 MarkdownExtensions.ts 并入） ===== */

let cachedFootnoteExtensions: AnyExtension[] | null = null

/**
 * @description 组装 Markdown 图片与脚注扩展，使附件图片和脚注在阅读窗内可见、可跳转。
 * @param paperId 当前 Markdown 附件所属论文 id；普通 Markdown 图片可为空。
 * @returns 图片、脚注引用与脚注定义扩展。
 */
export function createMarkdownExtensions(paperId = ''): AnyExtension[] {
  const image = Node.create({
    name: 'markdownImage',
    group: 'inline',
    inline: true,
    atom: true,
    selectable: true,
    addAttributes() {
      return {
        src: { default: null },
        alt: { default: null },
        title: { default: null },
      }
    },
    parseHTML() {
      return [
        { tag: 'img[src]' },
      ]
    },
    renderHTML({ HTMLAttributes }) {
      const src = resolveImageSource(String(HTMLAttributes.src ?? ''), paperId)
      return [
        'img',
        mergeAttributes(HTMLAttributes, {
          src,
          class: 'my-4 max-w-full rounded border border-hairline',
        }),
      ]
    },
    markdownTokenName: 'image',
    parseMarkdown(token: MarkdownToken) {
      return {
        type: 'markdownImage',
        attrs: {
          src: String(token.href ?? ''),
          alt: String(token.text ?? ''),
          title: token.title == null
            ? null
            : String(token.title),
        },
      }
    },
    renderMarkdown(node) {
      const alt = escapeMarkdownLabel(String(node.attrs?.alt ?? ''))
      const src = String(node.attrs?.src ?? '')
      const title = node.attrs?.title
        ? ` "${String(node.attrs.title).replaceAll('"', '\\"')}"`
        : ''
      return `![${alt}](${src}${title})`
    },
  })

  const blockImage = Node.create({
    name: 'markdownBlockImage',
    group: 'block',
    atom: true,
    selectable: true,
    addAttributes() {
      return {
        src: { default: null },
        alt: { default: null },
        title: { default: null },
      }
    },
    renderHTML({ HTMLAttributes }) {
      const src = resolveImageSource(String(HTMLAttributes.src ?? ''), paperId)
      return [
        'img',
        mergeAttributes(HTMLAttributes, {
          src,
          class: 'my-4 max-w-full rounded border border-hairline',
        }),
      ]
    },
    markdownTokenName: 'markdownBlockImage',
    markdownTokenizer: {
      name: 'markdownBlockImage',
      level: 'block',
      start: (src) => {
        const match = /^ {0,3}!\[.*\]\(.*\)[ \t]*(?:\r?\n|$)/m.exec(src)
        return match?.index ?? -1
      },
      tokenize: (src, _tokens, lexer) => {
        const match = /^ {0,3}(!\[.*\]\(.*\))[ \t]*(?:\r?\n|$)/.exec(src)
        if (!match)
          return undefined
        const tokens = lexer.inlineTokens(match[1])
        if (tokens.length !== 1 || tokens[0].type !== 'image')
          return undefined
        const token = tokens[0]
        return {
          type: 'markdownBlockImage',
          raw: match[0],
          href: String(token.href ?? ''),
          text: String(token.text ?? ''),
          title: token.title == null
            ? null
            : String(token.title),
        }
      },
    },
    parseMarkdown(token: MarkdownToken) {
      return {
        type: 'markdownBlockImage',
        attrs: {
          src: String(token.href ?? ''),
          alt: String(token.text ?? ''),
          title: token.title == null
            ? null
            : String(token.title),
        },
      }
    },
    renderMarkdown(node) {
      const alt = escapeMarkdownLabel(String(node.attrs?.alt ?? ''))
      const src = String(node.attrs?.src ?? '')
      const title = node.attrs?.title
        ? ` "${String(node.attrs.title).replaceAll('"', '\\"')}"`
        : ''
      return `![${alt}](${src}${title})`
    },
  })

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
        const label = safeFootnoteLabel(String(node.attrs.label ?? ''))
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
        return `[^${safeFootnoteLabel(String(node.attrs?.label ?? ''))}]`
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
        const label = safeFootnoteLabel(String(node.attrs.label ?? ''))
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
        const label = safeFootnoteLabel(String(node.attrs?.label ?? ''))
        const body = helpers.renderChildren(node).replace(/\s+/g, ' ').trim()
        return `[^${label}]: ${body}`
      },
    })

    cachedFootnoteExtensions = [footnoteReference, footnoteDefinition]
  }

  return [image, blockImage, ...cachedFootnoteExtensions]
}

/**
 * @description 把 Markdown 中的附件裁剪相对路径映射到受校验的 pbimg 地址。
 * @param src Markdown 图片路径。
 * @param paperId 当前论文 id。
 * @returns 阅读窗使用的图片地址。
 */
function resolveImageSource(src: string, paperId: string): string {
  const match = /^\.?\/\.(figure|table)\/([^/]+)\/([^/]+)$/.exec(src)
  if (!match || !paperId)
    return src
  const kind = match[1] === 'table'
    ? 'table'
    : 'figure'
  const params = new URLSearchParams({ paper: paperId })
  return `pbimg://${kind}/${encodeURIComponent(match[2])}/${encodeURIComponent(match[3])}?${params}`
}

/**
 * @description 清理脚注标签，使其可安全用于 Markdown 与 HTML 锚点。
 * @param label 原始脚注标签。
 * @returns 字母、数字、下划线与连字符组成的标签。
 */
function safeFootnoteLabel(label: string): string {
  return label.replace(/[^\w-]/g, '-') || 'note'
}

/**
 * @description 转义图片替代文本中的 Markdown 方括号与反斜线。
 * @param label 图片替代文本。
 * @returns 可用于 Markdown 图片语法的文本。
 */
function escapeMarkdownLabel(label: string): string {
  return label.replace(/[\\[\]]/g, '\\$&')
}
